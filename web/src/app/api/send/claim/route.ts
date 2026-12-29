import { fail, json, rateLimited } from "@/lib/server/http";
import { geoBlocked } from "@/lib/server/geo";
import { relayLinkClaim } from "@/lib/server/send";

/**
 * POST /api/send/claim { id, recipient, keySignature }: Veul's relayer submits the claim and pays its gas.
 * keySignature is the claim key's EIP-712 signature over (sender, nonce, recipient), made in the recipient's browser.
 */
export async function POST(request: Request) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  // The recipient is a stranger to Veul: their region is checked here, at claim time (docs/send-by-link-plan.md).
  const blocked = await geoBlocked(request);
  if (blocked) return blocked;
  let body: { id?: unknown; recipient?: unknown; keySignature?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(new Error("Body must be JSON"), 400);
  }
  try {
    const outcome = await relayLinkClaim(String(body.id ?? ""), String(body.recipient ?? ""), String(body.keySignature ?? ""));
    if (outcome.ok) return json(outcome);
    const status = outcome.status === "busy" ? 429 : outcome.status === "claiming" || outcome.status === "queued" ? 409 : 422;
    return json({ error: outcome.message, status: outcome.status }, 0, status);
  } catch (error) {
    return fail(error);
  }
}
