import "server-only";
import { getAddress, isAddress, parseUnits, verifyTypedData, type Address, type Hex } from "viem";
import { serverEnv } from "./env";

/**
 * x402 (v2, scheme "exact"): an agent that is over the free per-IP limit can pay per request in USDG instead of
 * waiting. Under the limit nothing is charged and payment headers are ignored.
 *
 * USDG on Robinhood Chain supports EIP-3009 transferWithAuthorization, so the payer only signs; the facilitator
 * (Primer by default, which lists eip155:4663) sends the transfer and pays the gas. The signed authorization names
 * our wallet and the exact amount, so a facilitator cannot redirect the money; the worst it can do is fail.
 * Checked onchain on 2026-12-30: USDG's EIP-712 domain is name "Global Dollar", version "1".
 *
 * Spec: github.com/x402-foundation/x402 (specs/x402-specification-v2.md, transports-v2/http.md, transports-v2/mcp.md).
 */

export const X402_NETWORK = "eip155:4663";
const CHAIN_ID = 4663;
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" as const;
const USDG_DOMAIN = { name: "Global Dollar", version: "1" } as const;
const DEFAULT_FACILITATOR = "https://x402.primer.systems";
const DEFAULT_PRICE_USDG = "0.01";
const MAX_TIMEOUT_SECONDS = 120;

export type PaymentRequirements = {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string; assetTransferMethod: "eip3009" };
};

export type PaymentRequired = {
  x402Version: 2;
  error: string;
  resource: { url: string; description: string; mimeType: string };
  accepts: PaymentRequirements[];
};

export type SettlementResponse = { success: boolean; transaction: string; network: string; payer?: string; errorReason?: string };

type Authorization = { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string };
type PaymentPayload = {
  x402Version?: number;
  accepted?: Partial<PaymentRequirements>;
  payload?: { signature?: string; authorization?: Partial<Authorization> };
};

const TRANSFER_WITH_AUTHORIZATION = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The price and wallet for paid requests, or null when x402 is off (no wallet to receive payments). */
export async function x402Config(): Promise<{ payTo: Address; amount: bigint; price: string; facilitator: string } | null> {
  const env = await serverEnv();
  const payTo = env.X402_PAY_TO || env.FEE_WALLET;
  if (!payTo || !isAddress(payTo)) return null;
  const price = env.X402_PRICE_USDG || DEFAULT_PRICE_USDG;
  return { payTo: getAddress(payTo), amount: parseUnits(price, 6), price, facilitator: (env.X402_FACILITATOR_URL || DEFAULT_FACILITATOR).replace(/\/$/, "") };
}

export function requirementsFor(config: { payTo: Address; amount: bigint }): PaymentRequirements {
  return {
    scheme: "exact",
    network: X402_NETWORK,
    amount: config.amount.toString(),
    asset: USDG,
    payTo: config.payTo,
    maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
    extra: { ...USDG_DOMAIN, assetTransferMethod: "eip3009" },
  };
}

export function paymentRequired(requirements: PaymentRequirements, resourceUrl: string, error: string): PaymentRequired {
  return {
    x402Version: 2,
    error,
    resource: { url: resourceUrl, description: "One Veul API request past the free per-minute limit", mimeType: "application/json" },
    accepts: [requirements],
  };
}

export function encodeHeader(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeHeader<T>(value: string): T | null {
  try {
    const binary = atob(value.trim());
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))) as T;
  } catch {
    return null;
  }
}

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Cheap checks before the facilitator is called, so junk headers cost one signature recovery and no network call:
 * the payment must match our requirements, be inside its time window, and be signed by its `from` address.
 * Returns an x402 error code, or null when the payment looks valid.
 */
async function precheck(payment: PaymentPayload, requirements: PaymentRequirements): Promise<string | null> {
  const accepted = payment.accepted ?? {};
  const authorization = payment.payload?.authorization ?? {};
  const signature = payment.payload?.signature;
  if (payment.x402Version !== 2) return "invalid_x402_version";
  if (accepted.scheme !== "exact") return "unsupported_scheme";
  if (accepted.network !== requirements.network) return "invalid_network";
  if (!same(accepted.asset, requirements.asset) || !same(accepted.payTo, requirements.payTo)) return "invalid_payment_requirements";
  if (!same(authorization.to, requirements.payTo)) return "invalid_exact_evm_payload_recipient_mismatch";
  let value: bigint, validAfter: bigint, validBefore: bigint;
  try {
    value = BigInt(authorization.value ?? "");
    validAfter = BigInt(authorization.validAfter ?? "");
    validBefore = BigInt(authorization.validBefore ?? "");
  } catch {
    return "invalid_payload";
  }
  if (value < BigInt(requirements.amount)) return "invalid_exact_evm_payload_authorization_value";
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (validBefore < now + 6n) return "invalid_exact_evm_payload_authorization_valid_before";
  if (validAfter > now) return "invalid_exact_evm_payload_authorization_valid_after";
  if (typeof authorization.from !== "string" || !isAddress(authorization.from)) return "invalid_payload";
  if (typeof authorization.nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(authorization.nonce)) return "invalid_payload";
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) return "invalid_payload";
  const valid = await verifyTypedData({
    address: getAddress(authorization.from),
    domain: { ...USDG_DOMAIN, chainId: CHAIN_ID, verifyingContract: USDG },
    types: TRANSFER_WITH_AUTHORIZATION,
    primaryType: "TransferWithAuthorization",
    message: {
      from: getAddress(authorization.from),
      to: getAddress(authorization.to as string),
      value,
      validAfter,
      validBefore,
      nonce: authorization.nonce as Hex,
    },
    signature: signature as Hex,
  }).catch(() => false);
  return valid ? null : "invalid_exact_evm_payload_signature";
}

/**
 * Checks the payment and has the facilitator settle it onchain before the request is served (the authorization's
 * nonce can be used once, so a replayed payment fails here). Settles first and serves after: an API response
 * cannot be taken back, a failed settle can simply be retried.
 */
export async function settlePayment(payment: unknown, requirements: PaymentRequirements, facilitator: string): Promise<SettlementResponse> {
  const failed = (errorReason: string, payer?: string): SettlementResponse => ({ success: false, errorReason, transaction: "", network: X402_NETWORK, payer });
  if (!payment || typeof payment !== "object") return failed("invalid_payload");
  const payload = payment as PaymentPayload;
  const payer = payload.payload?.authorization?.from;
  const problem = await precheck(payload, requirements);
  if (problem) return failed(problem, payer);
  try {
    const response = await fetch(`${facilitator}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirements }),
      signal: AbortSignal.timeout(20_000),
    });
    const result = (await response.json().catch(() => null)) as Partial<SettlementResponse> | null;
    if (!result || result.success !== true || typeof result.transaction !== "string") {
      return failed(typeof result?.errorReason === "string" ? result.errorReason : "unexpected_settle_error", payer);
    }
    return { success: true, transaction: result.transaction, network: X402_NETWORK, payer: result.payer ?? payer };
  } catch {
    return failed("unexpected_settle_error", payer);
  }
}

/**
 * Settlements of the requests in flight, so a route's response can carry the PAYMENT-RESPONSE header
 * (withPaymentResponse in http.ts). Keyed by the Request object, so entries go away with the request.
 */
export const settlements = new WeakMap<Request, SettlementResponse>();
