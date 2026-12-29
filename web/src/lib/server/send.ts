import "server-only";
import { createPublicClient, createWalletClient, getAddress, http, recoverMessageAddress, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import allowlist from "@/data/stock-allowlist.json";
import { robinhoodChain } from "@/lib/chain";
import {
  NAME_MAX,
  NOTE_MAX,
  giftHealth,
  giftProblem,
  keySigned,
  listMessage,
  randomLinkId,
  reasonText,
  relayClaim,
  senderSigned,
  type Gift,
  type GiftHealth,
} from "@/lib/send/core";
import { rpc, serverEnv } from "./env";
import { stockTokens } from "./stocks";

/**
 * Veul Send on the server: storing links (D1 send_links), reading their live state, and relaying claims.
 * Policy lives here, not in the contract: which tokens may be sent, the fee, and how many claims Veul pays gas for.
 */

const MIN_FEE_USD = 0.1;
/** Smallest gift worth paying gas for (also stops dust links from draining the relayer). */
const MIN_GIFT_USD = 1;
/** A claim in flight older than this is treated as dead (the Worker stopped before it could record the result). */
const CLAIMING_STALE_SECONDS = 120;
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
  status: "open" | "claiming" | "claimed";
  claiming_at: number | null;
  recipient: string | null;
  claim_tx: string | null;
  claimed_at: number | null;
};

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
const isDev = process.env.NODE_ENV === "development";

/** Contract, RPC and relayer. In development, SEND_DEV_* shell variables can point at a local anvil fork. */
export async function sendConfig(): Promise<{ address: Address | null; client: PublicClient; relayerKey: Hex | null; feeBps: number }> {
  const env = await serverEnv();
  const devRpc = isDev ? process.env.SEND_DEV_RPC : undefined;
  const address = (isDev && process.env.SEND_DEV_ADDRESS) || env.SEND_ADDRESS || null;
  const relayerKey = ((isDev && process.env.SEND_DEV_RELAYER_KEY) || env.SEND_RELAYER_KEY || null) as Hex | null;
  const client = devRpc ? createPublicClient({ chain: robinhoodChain, transport: http(devRpc) }) : await rpc();
  return { address: address ? getAddress(address) : null, client, relayerKey, feeBps: Number(env.SEND_FEE_BPS ?? "0") || 0 };
}

async function db(): Promise<D1Database> {
  const { LEDGER } = await serverEnv();
  if (!LEDGER) throw new Error("The database is not configured");
  return LEDGER;
}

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
  if (!config.address) throw new SendError("Veul Send is not live yet.", 503);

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
  const fromName = (input.fromName ?? "").trim().slice(0, NAME_MAX) || null;
  const note = (input.note ?? "").trim().slice(0, NOTE_MAX) || null;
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
  recipient: string | null;
  claimTx: string | null;
  claimedAt: number | null;
};

async function loadRow(id: string): Promise<Row | null> {
  if (!/^[0-9A-Za-z]{10}$/.test(id)) return null;
  return (await db()).prepare("SELECT * FROM send_links WHERE id = ?").bind(id).first<Row>();
}

/** A link as the claim page shows it, with its live state. The sender's signature is not included. */
export async function readLink(id: string): Promise<PublicLink | null> {
  const row = await loadRow(id);
  if (!row) return null;
  const [config, stocks] = await Promise.all([sendConfig(), stockTokens().catch(() => [])]);
  return publicLink(row, config.client, stocks);
}

type StockRow = Awaited<ReturnType<typeof stockTokens>>[number];

async function publicLink(row: Row, client: PublicClient, stocks: StockRow[]): Promise<PublicLink> {
  const stock = stocks.find((s) => s.address.toLowerCase() === row.token) ?? null;
  let status: LinkStatus;
  if (row.status === "claimed") status = "claimed";
  else if (row.status === "claiming" && Number(nowSeconds()) - (row.claiming_at ?? 0) < CLAIMING_STALE_SECONDS) status = "claiming";
  else {
    // The contract the gift was signed for, even if SEND_ADDRESS has moved on.
    const health = await giftHealth(client, toGift(row), getAddress(row.contract), nowSeconds());
    // Nonce spent without a claim through us: cancelled by the sender, or claimed directly onchain.
    status = health === "used" ? "cancelled" : health;
  }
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
    recipient: row.recipient,
    claimTx: row.claim_tx,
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
    live: Boolean(config.address),
    contract: config.address,
    feeBps: config.feeBps,
    minFeeUsd: MIN_FEE_USD,
    minGiftUsd: MIN_GIFT_USD,
    stocks: stocks
      .filter((s) => ALLOWED.has(s.address.toLowerCase()))
      .map((s) => ({ address: getAddress(s.address), symbol: s.symbol, name: s.name.replace(/ • Robinhood Token$/, ""), decimals: s.decimals, priceUsd: s.priceUsd, imageUrl: s.imageUrl })),
  };
}

/** How long one "show my links" signature stays good. */
const LIST_SIGNATURE_SECONDS = 24 * 3_600;
const LIST_LIMIT = 50;

/** The sender's most recent links, newest first, after checking their "show my links" signature. */
export async function listLinks(addressInput: string, issuedAt: number, signature: string): Promise<PublicLink[]> {
  let address: Address;
  try {
    address = getAddress(addressInput);
  } catch {
    throw new SendError("The wallet address is not valid.");
  }
  const now = Number(nowSeconds());
  if (!Number.isInteger(issuedAt) || issuedAt > now + 300 || now - issuedAt > LIST_SIGNATURE_SECONDS) throw new SendError("Sign again to see your links.", 401);
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new SendError("Sign again to see your links.", 401);
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message: listMessage(address, issuedAt), signature: signature as Hex });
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

export type ClaimOutcome = { ok: true; tx: Hex } | { ok: false; status: LinkStatus | "bad-signature" | "failed" | "busy"; message: string };

/**
 * Relays a claim: checks the claim key's signature offchain, holds the link while the transaction is in flight (so two
 * taps cannot pay gas twice), simulates, sends, and records the result. The recipient is whoever the key signed for.
 */
export async function relayLinkClaim(id: string, recipientInput: string, keySignature: string): Promise<ClaimOutcome> {
  const config = await sendConfig();
  if (!config.address || !config.relayerKey) return { ok: false, status: "failed", message: "Veul Send is not live yet." };
  const row = await loadRow(id);
  if (!row) return { ok: false, status: "failed", message: "This link does not exist." };
  if (row.status === "claimed") return { ok: false, status: "claimed", message: "This gift was already claimed." };

  let recipient: Address;
  try {
    recipient = getAddress(recipientInput);
  } catch {
    return { ok: false, status: "failed", message: "The wallet address is not valid." };
  }
  const gift = toGift(row);
  const contract = getAddress(row.contract);
  if (!(await keySigned(gift, recipient, keySignature, contract, robinhoodChain.id))) {
    return { ok: false, status: "bad-signature", message: reasonText("bad-signature") };
  }

  const env = await serverEnv();
  const database = await db();
  const now = Number(nowSeconds());
  const dayStart = now - (now % 86_400);
  const limits = await database
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN sender = ? THEN 1 ELSE 0 END) AS mine FROM send_links WHERE claimed_at >= ?")
    .bind(row.sender, dayStart)
    .first<{ total: number; mine: number | null }>();
  if ((limits?.total ?? 0) >= (Number(env.SEND_DAILY_RELAYS) || 300) || (limits?.mine ?? 0) >= (Number(env.SEND_SENDER_DAILY_RELAYS) || 20)) {
    return { ok: false, status: "busy", message: "Too many gifts are being claimed today. Try again tomorrow." };
  }

  // Take the link: only one claim may be in flight (a stale hold from a stopped Worker is taken over).
  const held = await database
    .prepare("UPDATE send_links SET status = 'claiming', claiming_at = ? WHERE id = ? AND (status = 'open' OR (status = 'claiming' AND claiming_at < ?))")
    .bind(now, id, now - CLAIMING_STALE_SECONDS)
    .run();
  if (!held.meta.changes) return { ok: false, status: "claiming", message: "This gift is being claimed right now." };

  const release = () => database.prepare("UPDATE send_links SET status = 'open', claiming_at = NULL WHERE id = ? AND status = 'claiming'").bind(id).run();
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
    });
    if (!result.ok) {
      await release();
      return { ok: false, status: result.reason === "used" ? "cancelled" : result.reason, message: result.message };
    }
    await database
      .prepare("UPDATE send_links SET status = 'claimed', recipient = ?, claim_tx = ?, claimed_at = ? WHERE id = ?")
      .bind(recipient.toLowerCase(), result.tx.toLowerCase(), Number(nowSeconds()), id)
      .run();
    void warnIfRelayerLow(config.client, account.address);
    return { ok: true, tx: result.tx };
  } catch (error) {
    await release();
    throw error;
  }
}

async function warnIfRelayerLow(client: PublicClient, relayer: Address) {
  const balance = await client.getBalance({ address: relayer }).catch(() => null);
  // Shows in Workers logs (observability is on); the alert rule lives in the Cloudflare dashboard.
  if (balance !== null && balance < RELAYER_LOW_WEI) console.error(`[veul-send] relayer ${relayer} is low on gas: ${balance} wei`);
}
