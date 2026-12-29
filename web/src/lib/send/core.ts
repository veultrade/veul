/**
 * Veul Send: the parts shared by the browser, the server and the test script (web/scripts/send-check.mts).
 * Only viem is imported here, so Node can run this file directly.
 *
 * A gift is a Permit2 batch-witness signature by the sender, bound to a throwaway *claim key* (contracts/src/VeulSend.sol).
 * The link is `veul.trade/g/<id>#<claim key>`: the gift itself is stored by Veul under the id, the claim key's private
 * half only lives in the fragment, which browsers never send to a server. Veul alone can therefore never claim a gift.
 */
import {
  bytesToHex,
  decodeErrorResult,
  getAddress,
  encodeFunctionData,
  hexToBytes,
  keccak256,
  parseAbi,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";

export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** Longest a link may stay claimable, and the default the app offers (decided 2026-12-28). */
export const MAX_LINK_DAYS = 30;
export const DEFAULT_LINK_DAYS = 7;
export const NOTE_MAX = 120;
export const NAME_MAX = 32;

export const SEND_ABI = parseAbi([
  "struct Gift { address sender; address token; uint256 amount; uint256 fee; uint256 nonce; uint256 deadline; address claimKey; }",
  "function claim(Gift gift, bytes senderSignature, address recipient, bytes keySignature)",
  "function permitDigest(Gift gift) view returns (bytes32)",
  "function claimDigest(address sender, uint256 nonce, address recipient) view returns (bytes32)",
  "function isNonceUsed(address sender, uint256 nonce) view returns (bool)",
  "event Claimed(address indexed sender, uint256 indexed nonce, address indexed recipient, address token, uint256 amount, uint256 fee)",
  "error ZeroAddress()",
  "error ZeroAmount()",
  "error NotAToken()",
  "error BadClaimSignature()",
  // Raised inside Permit2 and passed through unchanged.
  "error InvalidNonce()",
  "error SignatureExpired(uint256 signatureDeadline)",
  "error InvalidSigner()",
  "error InvalidSignature()",
  "error InvalidSignatureLength()",
  "error InvalidAmount(uint256 maxAmount)",
]);

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function paused() view returns (bool)",
]);

export type Gift = {
  sender: Address;
  token: Address;
  amount: bigint;
  fee: bigint;
  nonce: bigint;
  deadline: bigint;
  claimKey: Address;
};

// ------------------------------------------------------------------------------------------------------------------
// Typed data
// ------------------------------------------------------------------------------------------------------------------

/** What the sender's wallet signs (Permit2 batch transfer with the claim key as witness). One entry without a fee. */
export function permitTypedData(gift: Gift, sendAddress: Address, chainId: number) {
  const permitted = [{ token: gift.token, amount: gift.amount }];
  if (gift.fee > 0n) permitted.push({ token: gift.token, amount: gift.fee });
  return {
    domain: { name: "Permit2", chainId, verifyingContract: PERMIT2 },
    types: {
      PermitBatchWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions[]" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "SendWitness" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      SendWitness: [{ name: "claimKey", type: "address" }],
    },
    primaryType: "PermitBatchWitnessTransferFrom",
    message: { permitted, spender: sendAddress, nonce: gift.nonce, deadline: gift.deadline, witness: { claimKey: gift.claimKey } },
  } as const;
}

/** What the claim key signs: which wallet receives this gift. */
export function claimTypedData(gift: Pick<Gift, "sender" | "nonce">, recipient: Address, sendAddress: Address, chainId: number) {
  return {
    domain: { name: "VeulSend", version: "1", chainId, verifyingContract: sendAddress },
    types: {
      Claim: [
        { name: "sender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "recipient", type: "address" },
      ],
    },
    primaryType: "Claim",
    message: { sender: gift.sender, nonce: gift.nonce, recipient },
  } as const;
}

// ------------------------------------------------------------------------------------------------------------------
// Checks (cheap, offchain; the contract checks everything again)
// ------------------------------------------------------------------------------------------------------------------

const HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;

/** True for a 65-byte signature with low s and v 27/28: the only shape VeulSend accepts from the claim key. */
export function isCanonicalSignature(signature: string): signature is Hex {
  if (!SIGNATURE.test(signature)) return false;
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = parseInt(signature.slice(130, 132), 16);
  return s <= HALF_ORDER && (v === 27 || v === 28);
}

/** Why a gift could not be stored or claimed, or null when its fields are sound. `now` in unix seconds. */
export function giftProblem(gift: Gift, now: bigint): string | null {
  if (gift.amount <= 0n) return "The amount must be more than zero.";
  if (gift.fee < 0n) return "The fee cannot be negative.";
  if (gift.nonce < 0n || gift.nonce >= 1n << 256n) return "The nonce is out of range.";
  if (gift.deadline <= now) return "This link has already expired.";
  if (gift.deadline > now + BigInt(MAX_LINK_DAYS * 86_400 + 3_600)) return `A link can stay open for at most ${MAX_LINK_DAYS} days.`;
  const zero = "0x0000000000000000000000000000000000000000";
  if ([gift.sender, gift.token, gift.claimKey].some((a) => a.toLowerCase() === zero)) return "An address is missing.";
  if (gift.claimKey.toLowerCase() === gift.sender.toLowerCase()) return "The claim key must be a new key, not the sender.";
  return null;
}

/** Did the sender's own key sign this gift? (Plain wallets only; Permit2 also accepts EIP-1271 contract wallets.) */
export async function senderSigned(gift: Gift, signature: Hex, sendAddress: Address, chainId: number): Promise<boolean> {
  try {
    const signer = await recoverTypedDataAddress({ ...permitTypedData(gift, sendAddress, chainId), signature });
    return signer.toLowerCase() === gift.sender.toLowerCase();
  } catch {
    return false;
  }
}

/** Did the link's claim key sign this recipient? Mirrors VeulSend's own check, including the low-s rule. */
export async function keySigned(gift: Gift, recipient: Address, signature: string, sendAddress: Address, chainId: number): Promise<boolean> {
  if (!isCanonicalSignature(signature)) return false;
  try {
    const signer = await recoverTypedDataAddress({ ...claimTypedData(gift, recipient, sendAddress, chainId), signature });
    return signer.toLowerCase() === gift.claimKey.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * The message a sender signs (personal_sign) to see their own links: notes and amounts are not public by address.
 * It names the site, so a signature asked for by another site does not work here, and it is good for a few hours.
 */
export const LIST_SIGNATURE_SECONDS = 6 * 3_600;
export function listMessage(origin: string, address: string, issuedAt: number): string {
  return `Veul Send: show my gift links\nSite: ${origin}\nWallet: ${address.toLowerCase()}\nIssued: ${issuedAt}`;
}

// ------------------------------------------------------------------------------------------------------------------
// Card text (name and note)
// ------------------------------------------------------------------------------------------------------------------

/** Removes control, format and direction-override characters (they can hide or reorder text on the card). */
export function cleanText(value: string, max: number): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);
}

const LINKISH = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|io|xyz|trade|app|net|org|co|link|me|gg|ly|to|so|ai|finance)\b)/i;
const RESERVED_NAME = /\b(veul|robinhood|support|admin|official|team|security)\b/i;

/** Why a name or note cannot go on a gift card, or null. Links and staff-sounding names are refused (phishing). */
export function cardTextProblem(fromName: string, note: string): string | null {
  if (LINKISH.test(fromName) || LINKISH.test(note)) return "Links can't go on a gift card.";
  if (RESERVED_NAME.test(fromName)) return "Pick another name: it sounds like Veul staff.";
  return null;
}

// ------------------------------------------------------------------------------------------------------------------
// Link codec: the claim key in the URL fragment
// ------------------------------------------------------------------------------------------------------------------

/** 32-byte private key → 43 base64url characters for the fragment. */
export function encodeClaimKey(privateKey: Hex): string {
  const bytes = hexToBytes(privateKey);
  if (bytes.length !== 32) throw new Error("A claim key is 32 bytes");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The fragment back into a private key, or null if it is not one (a link copied only in part). */
export function decodeClaimKey(fragment: string): Hex | null {
  const text = fragment.replace(/^#/, "").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=");
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return bytes.length === 32 ? bytesToHex(bytes) : null;
}

/** A random 256-bit Permit2 nonce (unordered nonces: any unused value works, so randomness avoids collisions). */
export function randomNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return BigInt(bytesToHex(bytes));
}

/** Short public id for the link path: 10 base62 characters (about 59 bits). */
export function randomLinkId(): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => alphabet[b % 62]).join("");
}

// ------------------------------------------------------------------------------------------------------------------
// Onchain state of a gift
// ------------------------------------------------------------------------------------------------------------------

export type GiftHealth =
  | "open" // claimable right now
  | "used" // nonce spent: claimed or cancelled
  | "expired"
  | "short" // sender holds less than amount + fee
  | "unapproved" // sender's Permit2 allowance for this token is too low
  | "paused"; // the token's issuer paused transfers

/** Reads what decides whether a claim would go through now. */
export async function giftHealth(client: PublicClient, gift: Gift, sendAddress: Address, now: bigint): Promise<GiftHealth> {
  const [used, balance, allowance, paused] = await Promise.all([
    client.readContract({ address: sendAddress, abi: SEND_ABI, functionName: "isNonceUsed", args: [gift.sender, gift.nonce] }),
    client.readContract({ address: gift.token, abi: ERC20_ABI, functionName: "balanceOf", args: [gift.sender] }),
    client.readContract({ address: gift.token, abi: ERC20_ABI, functionName: "allowance", args: [gift.sender, PERMIT2] }),
    // Plain ERC-20s have no paused(); only Robinhood stock tokens do.
    client.readContract({ address: gift.token, abi: ERC20_ABI, functionName: "paused" }).catch(() => false),
  ]);
  if (used) return "used";
  if (gift.deadline < now) return "expired";
  if (paused) return "paused";
  const total = gift.amount + gift.fee;
  if (balance < total) return "short";
  if (allowance < total) return "unapproved";
  return "open";
}

// ------------------------------------------------------------------------------------------------------------------
// Relaying a claim
// ------------------------------------------------------------------------------------------------------------------

export type RelayResult =
  | { ok: true; tx: Hex }
  // "pending": sent, but no receipt within the wait; the caller settles it later by its hash.
  | { ok: false; reason: GiftHealth | "bad-signature" | "failed" | "pending"; message: string; tx?: Hex };

const REASON_TEXT: Record<Exclude<GiftHealth, "open"> | "bad-signature" | "failed" | "pending", string> = {
  used: "This gift was already claimed or cancelled.",
  expired: "This gift has expired.",
  short: "The sender no longer holds enough of this stock.",
  unapproved: "The sender has not finished setting up this stock for gifts.",
  paused: "The issuer has paused transfers of this stock for now.",
  "bad-signature": "This link does not match the gift.",
  failed: "The claim did not go through. Try again in a moment.",
  pending: "Your claim is on its way. Check again in a minute.",
};

export function reasonText(reason: keyof typeof REASON_TEXT): string {
  return REASON_TEXT[reason];
}

/**
 * Simulates the claim from the relayer, signs it, hands the transaction hash to `onSigned` (so the caller can record
 * it before anything is broadcast), sends it and waits for the receipt. A revert is explained through
 * `giftHealth`, because Permit2's token transfer helper hides the token's own reason (TRANSFER_FROM_FAILED).
 */
export async function relayClaim(args: {
  client: PublicClient;
  wallet: WalletClient;
  sendAddress: Address;
  gift: Gift;
  senderSignature: Hex;
  recipient: Address;
  keySignature: Hex;
  now: bigint;
  receiptTimeoutMs?: number;
  /** Called with the hash after signing and before sending; if it throws, nothing is sent. */
  onSigned?: (tx: Hex) => Promise<void>;
}): Promise<RelayResult> {
  const { client, wallet, sendAddress, gift, senderSignature, recipient, keySignature, now } = args;
  const account = wallet.account;
  if (!account) throw new Error("The relayer wallet has no account");
  const call = {
    address: sendAddress,
    abi: SEND_ABI,
    functionName: "claim",
    args: [gift, senderSignature, getAddress(recipient), keySignature],
    account,
  } as const;

  try {
    await client.simulateContract(call);
  } catch (error) {
    return explain(error, client, gift, sendAddress, now);
  }

  // Sign first and know the hash, so a send that fails halfway (timeout, a Worker stopping) can still be settled.
  const request = await wallet.prepareTransactionRequest({
    account,
    chain: wallet.chain,
    to: sendAddress,
    data: encodeFunctionData({ abi: SEND_ABI, functionName: "claim", args: call.args }),
  });
  const serialized = await wallet.signTransaction(request as Parameters<typeof wallet.signTransaction>[0]);
  const tx = keccak256(serialized);
  if (args.onSigned) await args.onSigned(tx);
  try {
    await wallet.sendRawTransaction({ serializedTransaction: serialized });
  } catch {
    // The node may have taken it anyway; the receipt below (or a later settle) decides.
  }
  let receipt;
  try {
    receipt = await client.waitForTransactionReceipt({ hash: tx, timeout: args.receiptTimeoutMs ?? 30_000 });
  } catch {
    return { ok: false, reason: "pending", message: reasonText("pending"), tx };
  }
  if (receipt.status === "success") return { ok: true, tx };
  // Lost a race (another claim landed first) or the state changed between simulation and inclusion.
  const health = await giftHealth(client, gift, sendAddress, now).catch(() => "open" as const);
  const reason = health === "open" ? "failed" : health;
  return { ok: false, reason, message: reasonText(reason), tx };
}

async function explain(error: unknown, client: PublicClient, gift: Gift, sendAddress: Address, now: bigint): Promise<RelayResult> {
  const name = revertName(error);
  if (name === "BadClaimSignature") return { ok: false, reason: "bad-signature", message: reasonText("bad-signature") };
  if (name === "InvalidNonce") return { ok: false, reason: "used", message: reasonText("used") };
  if (name === "SignatureExpired") return { ok: false, reason: "expired", message: reasonText("expired") };
  if (name === "InvalidSigner" || name === "InvalidSignature" || name === "InvalidSignatureLength") {
    return { ok: false, reason: "bad-signature", message: "The sender's signature does not match this gift." };
  }
  const health = await giftHealth(client, gift, sendAddress, now).catch(() => "open" as const);
  const reason = health === "open" ? "failed" : health;
  return { ok: false, reason, message: reasonText(reason) };
}

/** The custom error name in a viem contract error, if the revert data decodes against SEND_ABI. */
function revertName(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth++) {
    const node = current as { data?: unknown; errorName?: string; cause?: unknown };
    if (typeof node.errorName === "string") return node.errorName;
    if (node.data && typeof node.data === "object" && "errorName" in node.data) return String((node.data as { errorName: string }).errorName);
    if (typeof node.data === "string" && node.data.startsWith("0x") && node.data.length >= 10) {
      try {
        return decodeErrorResult({ abi: SEND_ABI, data: node.data as Hex }).errorName;
      } catch {
        return null;
      }
    }
    current = node.cause;
  }
  return null;
}
