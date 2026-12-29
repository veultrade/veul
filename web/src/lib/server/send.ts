import "server-only";
import { cache } from "react";
import { createPublicClient, createWalletClient, getAddress, http, parseAbi, recoverMessageAddress, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import allowlist from "@/data/stock-allowlist.json";
import { robinhoodChain } from "@/lib/chain";
import {
  LIST_SIGNATURE_SECONDS,
  NAME_MAX,
  NOTE_MAX,
  cardTextProblem,
  cleanText,
  giftHealth,
  giftProblem,
  keySigned,
  listMessage,
  randomLinkId,
  reasonText,
  relayClaim,
  SEND_ABI,
  senderSigned,
  type Gift,
  type GiftHealth,
} from "@/lib/send/core";
import { APP_URL, SITE_URL } from "@/lib/urls";
import { rpc, serverEnv } from "./env";
import { stockTokens } from "./stocks";

/**
 * Veul Send on the server: storing links (D1 send_links), reading their live state, and relaying claims.
 * Policy lives here, not in the contract: which tokens may be sent, the fee, and how many claims Veul pays gas for.
 */

const MIN_FEE_USD = 0.1;
/** Smallest gift worth paying gas for (also stops dust links from draining the relayer). */
const MIN_GIFT_USD = 1;
/** A claim taken but never signed older than this is treated as dead (the Worker stopped before sending). */
const CLAIMING_STALE_SECONDS = 120;
/** A signed claim with no receipt after this long is treated as dropped, and the link opens again. */
const DROPPED_SECONDS = 600;
/** Open links one wallet may have at a time (each one is a gas bill Veul may have to pay). */
const MAX_OPEN_LINKS = 20;
/** Below this the relayer logs an alert on every claim. */
const RELAYER_LOW_WEI = 3_000_000_000_000_000n; // 0.003 ETH, about 200 claims

type Row = {
  id: string;
  contract: string;
  sender: string;
  token: string;
  amount: string;
  fee: string;
  nonce: string;
  deadline: number;
  claim_key: string;
  sender_sig: string;
  from_name: string | null;
  note: string | null;
  created_at: number;
  status: "open" | "claiming" | "claimed" | "cancelled";
  claiming_at: number | null;
  recipient: string | null;
  claim_tx: string | null;
  claimed_at: number | null;
};

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
const isDev = process.env.NODE_ENV === "development";

/**
 * Contract, RPC, relayer and the SEND_ENABLED switch ("on" opens Send; anything else keeps it closed, also for claims).
 * In development, SEND_DEV_* shell variables point at a local anvil fork and open Send on their own.
 */
export async function sendConfig(): Promise<{ enabled: boolean; address: Address | null; client: PublicClient; relayerKey: Hex | null; feeBps: number }> {
  const env = await serverEnv();
  const enabled = (isDev && Boolean(process.env.SEND_DEV_ADDRESS)) || env.SEND_ENABLED === "on";
  const devRpc = isDev ? process.env.SEND_DEV_RPC : undefined;
  const address = (isDev && process.env.SEND_DEV_ADDRESS) || env.SEND_ADDRESS || null;
  const relayerKey = ((isDev && process.env.SEND_DEV_RELAYER_KEY) || env.SEND_RELAYER_KEY || null) as Hex | null;
  const client = devRpc ? createPublicClient({ chain: robinhoodChain, transport: http(devRpc) }) : await rpc();
  return { enabled, address: address ? getAddress(address) : null, client, relayerKey, feeBps: Number(env.SEND_FEE_BPS ?? "0") || 0 };
}

async function db(): Promise<D1Database> {
  const { LEDGER } = await serverEnv();
  if (!LEDGER) throw new Error("The database is not configured");
  return LEDGER;
}

const BALANCE_ABI = parseAbi(["function balanceOf(address) view returns (uint256)"]);

const ALLOWED = new Map((allowlist.tokens as { symbol: string; address: string }[]).map((t) => [t.address.toLowerCase(), t.symbol]));

function toGift(row: Row): Gift {
  return {
    sender: getAddress(row.sender),
    token: getAddress(row.token),
    amount: BigInt(row.amount),
    fee: BigInt(row.fee),
    nonce: BigInt(row.nonce),
    deadline: BigInt(row.deadline),
    claimKey: getAddress(row.claim_key),
  };
}

async function stockInfo(token: string) {
  const stocks = await stockTokens().catch(() => []);
  return stocks.find((s) => s.address.toLowerCase() === token.toLowerCase()) ?? null;
}

const units = (amount: bigint, decimals: number) => Number(amount) / 10 ** decimals;

// ------------------------------------------------------------------------------------------------------------------
// Create
// ------------------------------------------------------------------------------------------------------------------

export type CreateInput = {
  sender: string;
  token: string;
  amount: string;
  fee: string;
  nonce: string;
  deadline: number;
  claimKey: string;
  senderSignature: string;
  fromName?: string;
  note?: string;
};

export class SendError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** Checks a signed gift and stores it. Returns the link id; the app appends `#<claim key>` itself. */
export async function createLink(input: CreateInput): Promise<{ id: string }> {
  const config = await sendConfig();
  if (!config.enabled || !config.address) throw new SendError("Veul Send is not live yet.", 503);

  let gift: Gift;
  try {
    gift = {
      sender: getAddress(input.sender),
      token: getAddress(input.token),
      amount: BigInt(input.amount),
      fee: BigInt(input.fee),
      nonce: BigInt(input.nonce),
      deadline: BigInt(input.deadline),
      claimKey: getAddress(input.claimKey),
    };
  } catch {
    throw new SendError("The gift is malformed.");
  }
  const problem = giftProblem(gift, nowSeconds());
  if (problem) throw new SendError(problem);
  if (!ALLOWED.has(gift.token.toLowerCase())) throw new SendError("Only listed stock tokens can be sent.");
  const fromName = cleanText(String(input.fromName ?? ""), NAME_MAX) || null;
  const note = cleanText(String(input.note ?? ""), NOTE_MAX) || null;
  const textProblem = cardTextProblem(fromName ?? "", note ?? "");
  if (textProblem) throw new SendError(textProblem);
  if (!/^0x[0-9a-fA-F]{130}$/.test(input.senderSignature)) throw new SendError("The signature is malformed.");
  const signature = input.senderSignature as Hex;

  // Contract wallets (and EIP-7702 delegated ones) sign through EIP-1271, which we cannot check offline: not yet.
  const code = await config.client.getCode({ address: gift.sender });
  if (code && code !== "0x") throw new SendError("Smart-contract wallets can't create links yet. Use a regular wallet.");
  if (!(await senderSigned(gift, signature, config.address, robinhoodChain.id))) throw new SendError("The signature does not match this gift.");

  const stock = await stockInfo(gift.token);
  if (!stock) throw new SendError("This stock's price is unavailable right now. Try again in a moment.", 503);
  const giftUsd = units(gift.amount, stock.decimals) * stock.priceUsd;
  if (giftUsd < MIN_GIFT_USD) throw new SendError(`A gift must be worth at least $${MIN_GIFT_USD}.`);
  checkFee(gift, config.feeBps, stock.priceUsd, stock.decimals);

  const health = await giftHealth(config.client, gift, config.address, nowSeconds());
  if (health !== "open") throw new SendError(reasonText(health));
  await checkOpenLinks(gift, config.client, config.address);

  const id = randomLinkId();
  try {
    await (await db())
      .prepare(
        `INSERT INTO send_links (id, contract, sender, token, amount, fee, nonce, deadline, claim_key, sender_sig, from_name, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        config.address.toLowerCase(),
        gift.sender.toLowerCase(),
        gift.token.toLowerCase(),
        gift.amount.toString(),
        gift.fee.toString(),
        gift.nonce.toString(),
        Number(gift.deadline),
        gift.claimKey.toLowerCase(),
        signature.toLowerCase(),
        fromName,
        note,
        Number(nowSeconds()),
      )
      .run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error))) throw new SendError("This gift was already saved.", 409);
    throw error;
  }
  return { id };
}

/**
 * A wallet's open links must all fit in its balance together (else most of them would fail at claim time, on Veul's
 * gas), and there may be at most MAX_OPEN_LINKS. Links whose nonce was spent without a claim are marked cancelled.
 */
async function checkOpenLinks(gift: Gift, client: PublicClient, sendAddress: Address) {
  const database = await db();
  const { results } = await database
    .prepare("SELECT id, token, amount, fee, nonce, status FROM send_links WHERE sender = ? AND status IN ('open', 'claiming') AND deadline >= ?")
    .bind(gift.sender.toLowerCase(), Number(nowSeconds()))
    .all<Pick<Row, "id" | "token" | "amount" | "fee" | "nonce" | "status">>();
  const used = await Promise.all(
    results.map((row) =>
      client.readContract({ address: sendAddress, abi: SEND_ABI, functionName: "isNonceUsed", args: [gift.sender, BigInt(row.nonce)] }).catch(() => false),
    ),
  );
  const open = results.filter((row, i) => !used[i] || row.status === "claiming");
  const spent = results.filter((row, i) => used[i] && row.status === "open");
  if (spent.length) {
    await database.batch(spent.map((row) => database.prepare("UPDATE send_links SET status = 'cancelled' WHERE id = ? AND status = 'open'").bind(row.id)));
  }
  if (open.length >= MAX_OPEN_LINKS) throw new SendError(`You have ${MAX_OPEN_LINKS} open links. Cancel some, or wait until they are claimed or expire.`);
  const reserved = open.filter((row) => row.token === gift.token.toLowerCase()).reduce((sum, row) => sum + BigInt(row.amount) + BigInt(row.fee), 0n);
  if (reserved > 0n) {
    const balance = await client.readContract({ address: gift.token, abi: BALANCE_ABI, functionName: "balanceOf", args: [gift.sender] });
    if (reserved + gift.amount + gift.fee > balance) throw new SendError("Your open links already use most of this stock. Cancel one, or send less.");
  }
}

/** The fee must follow the current policy: none while SEND_FEE_BPS is 0, else bps of the gift with a $0.10 floor. */
function checkFee(gift: Gift, feeBps: number, priceUsd: number, decimals: number) {
  if (feeBps === 0) {
    if (gift.fee !== 0n) throw new SendError("Gifts are free right now; the fee must be zero.");
    return;
  }
  const byRate = (gift.amount * BigInt(feeBps)) / 10_000n;
  const floor = BigInt(Math.ceil((MIN_FEE_USD / priceUsd) * 10 ** decimals));
  const expected = byRate > floor ? byRate : floor;
  // Prices move between quoting and signing: accept 3% either way.
  if (gift.fee * 100n < expected * 97n || gift.fee * 100n > expected * 103n) throw new SendError("The fee does not match the current fee.");
}

// ------------------------------------------------------------------------------------------------------------------
// Read
// ------------------------------------------------------------------------------------------------------------------

export type LinkStatus = GiftHealth | "claimed" | "claiming" | "cancelled";

export type PublicLink = {
  id: string;
  /** The VeulSend contract the gift was signed for (the claim key signs for it too). */
  contract: string;
  /** Sender and Permit2 nonce: the claim key signs over both. */
  sender: string;
  nonce: string;
  fromName: string | null;
  note: string | null;
  token: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
  amount: string;
  fee: string;
  priceUsd: number | null;
  deadline: number;
  claimKey: string;
  status: LinkStatus;
  /** Who claimed it and the transaction: only for the recipient themselves (`viewer`) and in the sender's own list. */
  recipient: string | null;
  claimTx: string | null;
  claimedAt: number | null;
};

async function loadRow(id: string): Promise<Row | null> {
  if (!/^[0-9A-Za-z]{10}$/.test(id)) return null;
  return (await db()).prepare("SELECT * FROM send_links WHERE id = ?").bind(id).first<Row>();
}

/**
 * Brings a claim in flight up to date from its transaction: claimed once the receipt says so, open again if it
 * reverted or never landed. Without a hash it only times out (the Worker stopped before signing).
 */
async function settle(row: Row, client: PublicClient): Promise<Row> {
  if (row.status !== "claiming") return row;
  const database = await db();
  const now = Number(nowSeconds());
  const age = now - (row.claiming_at ?? 0);
  if (!row.claim_tx) {
    return age < CLAIMING_STALE_SECONDS ? row : release(database, row);
  }
  const receipt = await client.getTransactionReceipt({ hash: row.claim_tx as Hex }).catch(() => null);
  if (receipt?.status === "success") {
    await database.prepare("UPDATE send_links SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'claiming'").bind(now, row.id).run();
    return { ...row, status: "claimed", claimed_at: now };
  }
  if (receipt || age > DROPPED_SECONDS) return release(database, row);
  return row;
}

async function release(database: D1Database, row: Row): Promise<Row> {
  await database
    .prepare("UPDATE send_links SET status = 'open', claiming_at = NULL, recipient = NULL, claim_tx = NULL WHERE id = ? AND status = 'claiming' AND claiming_at IS ?")
    .bind(row.id, row.claiming_at)
    .run();
  return { ...row, status: "open", claiming_at: null, recipient: null, claim_tx: null };
}

/**
 * A link as the claim page shows it, with its live state. The sender's signature is never included; the recipient and
 * the transaction only when `viewer` is the recipient. Cached per request, so the page and its metadata share one read.
 */
export const readLink = cache(async (id: string, viewer?: string): Promise<PublicLink | null> => {
  const row = await loadRow(id);
  if (!row) return null;
  const [config, stocks] = await Promise.all([sendConfig(), stockTokens().catch(() => [])]);
  const link = await publicLink(row, config.client, stocks);
  return hideRecipient(link, viewer);
});

/** The stored state only, no chain reads: for the share image, which crawlers fetch often. */
export async function readStoredLink(id: string): Promise<PublicLink | null> {
  const row = await loadRow(id);
  if (!row) return null;
  const stocks = await stockTokens().catch(() => []);
  const link = toPublic(row, stocks, row.status === "claimed" ? "claimed" : row.status === "cancelled" || row.deadline < Number(nowSeconds()) ? "cancelled" : "open");
  return hideRecipient(link, undefined);
}

function hideRecipient(link: PublicLink, viewer: string | undefined): PublicLink {
  if (link.recipient && viewer && link.recipient === viewer.toLowerCase()) return link;
  return { ...link, recipient: null, claimTx: null };
}

type StockRow = Awaited<ReturnType<typeof stockTokens>>[number];

async function publicLink(stored: Row, client: PublicClient, stocks: StockRow[]): Promise<PublicLink> {
  const row = await settle(stored, client);
  let status: LinkStatus;
  if (row.status === "claimed") status = "claimed";
  else if (row.status === "claiming") status = "claiming";
  else if (row.status === "cancelled") status = "cancelled";
  else {
    // The contract the gift was signed for, even if SEND_ADDRESS has moved on.
    const health = await giftHealth(client, toGift(row), getAddress(row.contract), nowSeconds());
    // Nonce spent without a claim through us: cancelled by the sender, or claimed directly onchain.
    status = health === "used" ? "cancelled" : health;
  }
  return toPublic(row, stocks, status);
}

function toPublic(row: Row, stocks: StockRow[], status: LinkStatus): PublicLink {
  const stock = stocks.find((s) => s.address.toLowerCase() === row.token) ?? null;
  return {
    id: row.id,
    contract: getAddress(row.contract),
    sender: getAddress(row.sender),
    nonce: row.nonce,
    fromName: row.from_name,
    note: row.note,
    token: getAddress(row.token),
    symbol: stock?.symbol ?? ALLOWED.get(row.token) ?? "Stock",
    name: stock?.name.replace(/ • Robinhood Token$/, "") ?? "",
    decimals: stock?.decimals ?? 18,
    imageUrl: stock?.imageUrl ?? null,
    amount: row.amount,
    fee: row.fee,
    priceUsd: stock?.priceUsd ?? null,
    deadline: row.deadline,
    claimKey: getAddress(row.claim_key),
    status,
    recipient: status === "claimed" ? row.recipient : null,
    claimTx: status === "claimed" ? row.claim_tx : null,
    claimedAt: row.claimed_at,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// The sender's own view: setup for the send screen, and their links
// ------------------------------------------------------------------------------------------------------------------

export type SendSetup = {
  live: boolean;
  contract: string | null;
  feeBps: number;
  minFeeUsd: number;
  minGiftUsd: number;
  stocks: { address: string; symbol: string; name: string; decimals: number; priceUsd: number; imageUrl: string | null }[];
};

/** What the send screen needs: whether Send is live, the contract to sign for, the fee policy, and listed stocks. */
export async function sendSetup(): Promise<SendSetup> {
  const [config, stocks] = await Promise.all([sendConfig(), stockTokens().catch(() => [])]);
  return {
    live: config.enabled && Boolean(config.address),
    contract: config.address,
    feeBps: config.feeBps,
    minFeeUsd: MIN_FEE_USD,
    minGiftUsd: MIN_GIFT_USD,
    stocks: stocks
      .filter((s) => ALLOWED.has(s.address.toLowerCase()))
      .map((s) => ({ address: getAddress(s.address), symbol: s.symbol, name: s.name.replace(/ • Robinhood Token$/, ""), decimals: s.decimals, priceUsd: s.priceUsd, imageUrl: s.imageUrl })),
  };
}

const LIST_LIMIT = MAX_OPEN_LINKS;
/** Sites a "show my links" signature may name. */
const LIST_ORIGINS = new Set([new URL(SITE_URL).origin, new URL(APP_URL).origin]);

/** The sender's most recent links, newest first, after checking their "show my links" signature. */
export async function listLinks(addressInput: string, issuedAt: number, signature: string, origin: string): Promise<PublicLink[]> {
  let address: Address;
  try {
    address = getAddress(addressInput);
  } catch {
    throw new SendError("The wallet address is not valid.");
  }
  const now = Number(nowSeconds());
  if (!Number.isInteger(issuedAt) || issuedAt > now + 300 || now - issuedAt > LIST_SIGNATURE_SECONDS) throw new SendError("Sign again to see your links.", 401);
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature) || !LIST_ORIGINS.has(origin)) throw new SendError("Sign again to see your links.", 401);
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message: listMessage(origin, address, issuedAt), signature: signature as Hex });
  } catch {
    throw new SendError("Sign again to see your links.", 401);
  }
  if (signer.toLowerCase() !== address.toLowerCase()) throw new SendError("Sign again to see your links.", 401);

  const { results } = await (await db())
    .prepare("SELECT * FROM send_links WHERE sender = ? ORDER BY created_at DESC LIMIT ?")
    .bind(address.toLowerCase(), LIST_LIMIT)
    .all<Row>();
  const [config, stocks] = await Promise.all([sendConfig(), stockTokens().catch(() => [])]);
  return Promise.all(results.map((row) => publicLink(row, config.client, stocks)));
}

// ------------------------------------------------------------------------------------------------------------------
// Claim (relayer)
// ------------------------------------------------------------------------------------------------------------------

export type ClaimOutcome = { ok: true; tx: Hex } | { ok: false; status: LinkStatus | "bad-signature" | "failed" | "busy" | "queued"; message: string };

/**
 * Relays a claim. In order: the claim key's signature offchain (no gas for a wrong link), then one atomic UPDATE that
 * takes the link only if it is open, the sender has no other claim in flight, no other claim is being signed right now
 * (one relayer nonce at a time), and today's caps on signed claims have room. Then it simulates, signs, records the
 * transaction hash before sending, sends, and settles by the receipt. The recipient is whoever the key signed for.
 */
export async function relayLinkClaim(id: string, recipientInput: string, keySignature: string): Promise<ClaimOutcome> {
  const config = await sendConfig();
  if (!config.enabled || !config.address || !config.relayerKey) return { ok: false, status: "failed", message: "Veul Send is not live yet." };
  const stored = await loadRow(id);
  if (!stored) return { ok: false, status: "failed", message: "This link does not exist." };
  const row = await settle(stored, config.client);
  if (row.status === "claimed") return { ok: false, status: "claimed", message: "This gift was already claimed." };
  if (row.status === "cancelled") return { ok: false, status: "cancelled", message: reasonText("used") };

  let recipient: Address;
  try {
    recipient = getAddress(recipientInput);
  } catch {
    return { ok: false, status: "failed", message: "The wallet address is not valid." };
  }
  // Sending a gift back to its own sender moves nothing and only burns Veul's gas.
  if (recipient.toLowerCase() === row.sender) return { ok: false, status: "failed", message: "This gift is from your own wallet. Cancel it in My links instead." };
  const gift = toGift(row);
  const contract = getAddress(row.contract);
  if (!(await keySigned(gift, recipient, keySignature, contract, robinhoodChain.id))) {
    return { ok: false, status: "bad-signature", message: reasonText("bad-signature") };
  }

  const env = await serverEnv();
  const database = await db();
  const now = Number(nowSeconds());
  const dayStart = now - (now % 86_400);
  const stale = now - CLAIMING_STALE_SECONDS;
  const dailyTotal = Number(env.SEND_DAILY_RELAYS) || 300;
  const dailySender = Number(env.SEND_SENDER_DAILY_RELAYS) || 20;
  const held = await database
    .prepare(
      `UPDATE send_links SET status = 'claiming', claiming_at = ?1, recipient = ?2, claim_tx = NULL
       WHERE id = ?3
         AND (status = 'open' OR (status = 'claiming' AND claim_tx IS NULL AND claiming_at < ?4))
         AND NOT EXISTS (SELECT 1 FROM send_links o WHERE o.sender = ?5 AND o.id <> ?3 AND o.status = 'claiming'
                         AND (o.claim_tx IS NOT NULL OR o.claiming_at >= ?4))
         AND NOT EXISTS (SELECT 1 FROM send_links o WHERE o.id <> ?3 AND o.status = 'claiming' AND o.claim_tx IS NULL AND o.claiming_at >= ?4)
         AND (SELECT COUNT(*) FROM send_relays WHERE at >= ?6) < ?7
         AND (SELECT COUNT(*) FROM send_relays WHERE sender = ?5 AND at >= ?6) < ?8`,
    )
    .bind(now, recipient.toLowerCase(), id, stale, row.sender, dayStart, dailyTotal, dailySender)
    .run();
  if (!held.meta.changes) return whyNotHeld(database, id, row.sender, dayStart, dailyTotal, dailySender);

  const taken: Row = { ...row, status: "claiming", claiming_at: now, recipient: recipient.toLowerCase(), claim_tx: null };
  try {
    const account = privateKeyToAccount(config.relayerKey);
    const transport = http(isDev && process.env.SEND_DEV_RPC ? process.env.SEND_DEV_RPC : env.ALCHEMY_RPC_URL);
    const wallet = createWalletClient({ account, chain: robinhoodChain, transport });
    const result = await relayClaim({
      client: config.client,
      wallet,
      sendAddress: contract,
      gift,
      senderSignature: row.sender_sig as Hex,
      recipient,
      keySignature: keySignature as Hex,
      now: BigInt(now),
      // Recorded before broadcast: from here the link is only released by its receipt (or after DROPPED_SECONDS).
      onSigned: async (tx) => {
        await database.batch([
          database.prepare("UPDATE send_links SET claim_tx = ? WHERE id = ? AND status = 'claiming' AND claiming_at = ?").bind(tx.toLowerCase(), id, now),
          database.prepare("INSERT INTO send_relays (tx, link_id, sender, at) VALUES (?, ?, ?, ?)").bind(tx.toLowerCase(), id, row.sender, now),
        ]);
        taken.claim_tx = tx.toLowerCase();
      },
    });
    if (result.ok) {
      await database.prepare("UPDATE send_links SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'claiming'").bind(Number(nowSeconds()), id).run();
      void warnIfRelayerLow(config.client, account.address);
      return { ok: true, tx: result.tx };
    }
    if (result.reason === "pending") return { ok: false, status: "claiming", message: result.message };
    await release(database, taken);
    return { ok: false, status: result.reason === "used" ? "cancelled" : result.reason, message: result.message };
  } catch (error) {
    // Nothing signed yet: let go. Signed: keep it for settle(), the transaction may still land.
    if (!taken.claim_tx) await release(database, taken);
    throw error;
  }
}

/** Explains a claim that could not take the link (the atomic UPDATE above said no). */
async function whyNotHeld(database: D1Database, id: string, sender: string, dayStart: number, dailyTotal: number, dailySender: number): Promise<ClaimOutcome> {
  const row = await database.prepare("SELECT status FROM send_links WHERE id = ?").bind(id).first<{ status: string }>();
  if (row?.status === "claiming") return { ok: false, status: "claiming", message: "This gift is being claimed right now." };
  if (row?.status === "claimed") return { ok: false, status: "claimed", message: "This gift was already claimed." };
  const counts = await database
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN sender = ? THEN 1 ELSE 0 END) AS mine FROM send_relays WHERE at >= ?")
    .bind(sender, dayStart)
    .first<{ total: number; mine: number | null }>();
  if ((counts?.total ?? 0) >= dailyTotal || (counts?.mine ?? 0) >= dailySender) {
    return { ok: false, status: "busy", message: "Too many gifts are being claimed today. Try again tomorrow." };
  }
  return { ok: false, status: "queued", message: "Another gift is going out right now. Trying again in a few seconds." };
}

async function warnIfRelayerLow(client: PublicClient, relayer: Address) {
  const balance = await client.getBalance({ address: relayer }).catch(() => null);
  // Shows in Workers logs (observability is on); the alert rule lives in the Cloudflare dashboard.
  if (balance !== null && balance < RELAYER_LOW_WEI) console.error(`[veul-send] relayer ${relayer} is low on gas: ${balance} wei`);
}
