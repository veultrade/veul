import { fail, json, rateLimited } from "@/lib/server/http";
import { listLinks, SendError } from "@/lib/server/send";

/**
 * POST /api/send/mine { address, issuedAt, signature }: the sender's own links. The signature (personal_sign over
 * listMessage) proves the wallet; one stays good for a day, so the app asks for it at most once a day.
 */
export async function POST(request: Request) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  let body: { address?: unknown; issuedAt?: unknown; signature?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(new Error("Body must be JSON"), 400);
  }
  try {
    return json({ links: await listLinks(String(body.address ?? ""), Number(body.issuedAt), String(body.signature ?? "")) });
  } catch (error) {
    return error instanceof SendError ? json({ error: error.message }, 0, error.status) : fail(error);
  }
}
