import { fail, json, rateLimited } from "@/lib/server/http";
import { listLinks, SendError } from "@/lib/server/send";

/**
 * POST /api/send/mine { address, issuedAt, signature, origin }: the sender's own links. The signature (personal_sign
 * over listMessage, which names the site) proves the wallet; one stays good for six hours.
 */
export async function POST(request: Request) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  let body: { address?: unknown; issuedAt?: unknown; signature?: unknown; origin?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(new Error("Body must be JSON"), 400);
  }
  try {
    return json({ links: await listLinks(String(body.address ?? ""), Number(body.issuedAt), String(body.signature ?? ""), String(body.origin ?? "")) });
  } catch (error) {
    return error instanceof SendError ? json({ error: error.message }, 0, error.status) : fail(error);
  }
}
