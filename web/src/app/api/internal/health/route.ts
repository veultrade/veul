import { serverEnv } from "@/lib/server/env";
import { health } from "@/lib/server/health";
import { fail, json, sameSecret } from "@/lib/server/http";

/**
 * POST /api/internal/health: the daily health line (lib/server/health.ts), asked once a day by the VPS cron
 * (scripts/vps/market-feed.mjs). Bearer CLAIMS_TOKEN, like the claims job.
 */
export async function POST(request: Request) {
  const { CLAIMS_TOKEN } = await serverEnv();
  if (!CLAIMS_TOKEN) return fail(new Error("Not configured"), 503);
  if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${CLAIMS_TOKEN}`)) return fail(new Error("Unauthorized"), 401);
  try {
    return json(await health());
  } catch (error) {
    return fail(error);
  }
}
