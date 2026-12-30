import "server-only";
import { serverEnv } from "./env";
import {
  decodeHeader,
  encodeHeader,
  paymentRequired,
  requirementsFor,
  settlePayment,
  settlements,
  x402Config,
  type PaymentRequired,
  type SettlementResponse,
} from "./x402";

/**
 * JSON responses with a short shared cache for price data, and readable errors without internals.
 * bigint values (token amounts, permit fields) are sent as decimal strings.
 */
export function json(body: unknown, maxAgeSeconds = 0, status = 200) {
  return new Response(
    JSON.stringify(body, (_key, value) => (typeof value === "bigint" ? value.toString() : value)),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": maxAgeSeconds > 0 ? `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}` : "no-store",
      },
    },
  );
}

export function fail(error: unknown, status = 502) {
  const message = error instanceof Error ? error.message : "Something went wrong";
  // RPC errors carry the request body and node details; users only need to know to retry.
  if (/HTTP request failed|Status: 429|rate limit/i.test(message) && !/^GMGN|^DexScreener|^GeckoTerminal/.test(message)) {
    return json({ error: "The chain node is busy right now. Try again in a moment." }, 0, 503);
  }
  // RPC URLs carry the API key; never echo them back.
  const safe = message.replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 200);
  return json({ error: safe }, 0, status);
}

export const ADDRESS = /^0x[0-9a-fA-F]{40}$/;


/** Constant-time comparison, so a shared token cannot be guessed from response timing. */
export function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Same numbers as the bindings in wrangler.jsonc ("ratelimits"). */
const LIMITS = { API_LIMIT: 120, RPC_LIMIT: 300 } as const;
const PERIOD_SECONDS = 60;

/** The RateLimiter Durable Object (worker/rate-limiter.ts), as far as this file uses it. */
type StrictLimiter = {
  idFromName(name: string): unknown;
  get(id: unknown): { hit(name: string, limit: number, periodSeconds: number): Promise<boolean> };
};

/**
 * Exact per-IP count in one Durable Object per IP. If the object cannot be reached, the request is allowed (the
 * binding already passed it), except when the object reports it is overloaded: that only happens to one IP's
 * object under a flood from that IP, so the flood is refused.
 */
async function strictHit(strict: StrictLimiter, ip: string, which: keyof typeof LIMITS): Promise<boolean> {
  try {
    return await strict.get(strict.idFromName(ip)).hit(which, LIMITS[which], PERIOD_SECONDS);
  } catch (error) {
    const overloaded = error instanceof Error && /overloaded/i.test(error.message);
    if (!overloaded) console.error("rate limiter unavailable", error instanceof Error ? error.message : error);
    return !overloaded;
  }
}

/**
 * Per-IP rate limit for a public route (2026-11-26 review; strict since 2026-12-30). Returns a 429 response when
 * the caller is over the limit, otherwise null. Without the bindings (next dev) nothing is limited.
 *
 * On the API limit, a caller over the limit may pay for the request with x402 (lib/server/x402.ts): the 402 answer
 * carries the price in a PAYMENT-REQUIRED header, and a retry with a PAYMENT-SIGNATURE header is settled and then
 * served. The body keeps the plain `error` message, so the app shows the same text as before.
 */
export async function rateLimited(request: Request, which: "RPC_LIMIT" | "API_LIMIT" = "API_LIMIT"): Promise<Response | null> {
  const env = await serverEnv();
  const limiter = env[which];
  const strict = env.RATE_LIMITER as StrictLimiter | undefined;
  // Development only: the x-veul-limit-test header acts as if the caller were over the limit, to try x402 locally.
  const forceOver = process.env.NODE_ENV === "development" && Boolean(request.headers.get("x-veul-limit-test"));
  if (!limiter && !strict && !forceOver) return null;
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  // The binding is a cheap local first check: when it already says no, the Durable Object is not asked.
  let success = forceOver ? false : limiter ? (await limiter.limit({ key: ip })).success : true;
  if (success && strict) success = await strictHit(strict, ip, which);
  if (success) return null;
  const message = "Too many requests. Wait a minute and try again.";
  const config = which === "API_LIMIT" ? await x402Config() : null;
  if (!config) return json({ error: message }, 0, 429);

  const requirements = requirementsFor(config);
  const resourceUrl = new URL(request.url).pathname;
  const header = request.headers.get("payment-signature");
  if (!header) {
    const required = paymentRequired(requirements, resourceUrl, `${message} Or pay ${config.price} USDG for this request with x402.`);
    return paymentResponse(required, required.error);
  }
  const settlement = await settlePayment(decodeHeader(header), requirements, config.facilitator);
  if (settlement.success) {
    settlements.set(request, settlement);
    return null;
  }
  const required = paymentRequired(requirements, resourceUrl, `Payment was not accepted (${settlement.errorReason}).`);
  return paymentResponse(required, required.error, settlement);
}

/** A 402 with the x402 headers. Kept out of shared caches, since it differs per caller. */
export function paymentResponse(required: PaymentRequired, error: string, settlement?: SettlementResponse): Response {
  const response = json({ ...required, error }, 0, 402);
  response.headers.set("PAYMENT-REQUIRED", encodeHeader(required));
  if (settlement) response.headers.set("PAYMENT-RESPONSE", encodeHeader(settlement));
  return response;
}

/**
 * Wraps a route handler so a request that was paid for with x402 gets the PAYMENT-RESPONSE header (the
 * settlement transaction) on its answer. Unpaid requests pass through untouched.
 */
export function withPaymentResponse<Args extends unknown[]>(handler: (request: Request, ...args: Args) => Promise<Response>) {
  return async (request: Request, ...args: Args): Promise<Response> => {
    const response = await handler(request, ...args);
    const settlement = settlements.get(request);
    if (!settlement) return response;
    // Copy first: responses from the edge cache have immutable headers.
    const copy = new Response(response.body, response);
    copy.headers.set("PAYMENT-RESPONSE", encodeHeader(settlement));
    copy.headers.set("Cache-Control", "no-store");
    return copy;
  };
}
