import { DurableObject } from "cloudflare:workers";

type Bucket = { tokens: number; updatedAt: number };

/**
 * Strict per-IP rate limit (2026-12-30). Cloudflare's rate limit binding counts per instance and syncs late, so
 * parallel bursts and fresh connections got through (380 requests in a minute from one IP). One Durable Object per
 * IP sees every request from that IP, wherever it lands, so its count is exact.
 *
 * Token bucket per limit name: full at `limit`, refilled at limit/period, one token per request. The buckets live
 * in memory only: no storage writes per request. If the object is evicted after sitting idle, its buckets start
 * full again, which only matters for a caller that already paused long enough to refill most of the bucket.
 */
export class RateLimiter extends DurableObject {
  private buckets = new Map<string, Bucket>();

  /** Takes one token from the named bucket. Returns false when it is empty (the caller is over the limit). */
  hit(name: string, limit: number, periodSeconds: number): boolean {
    const now = Date.now();
    const refillPerMs = limit / (periodSeconds * 1000);
    const bucket = this.buckets.get(name) ?? { tokens: limit, updatedAt: now };
    const tokens = Math.min(limit, bucket.tokens + (now - bucket.updatedAt) * refillPerMs);
    const allowed = tokens >= 1;
    this.buckets.set(name, { tokens: allowed ? tokens - 1 : tokens, updatedAt: now });
    return allowed;
  }
}
