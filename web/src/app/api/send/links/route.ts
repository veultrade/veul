import { fail, json, rateLimited } from "@/lib/server/http";
import { geoBlocked } from "@/lib/server/geo";
import { createLink, SendError, type CreateInput } from "@/lib/server/send";

/**
 * POST /api/send/links: store a signed gift and get its link id. The app builds the full link itself as
 * `/g/<id>#<claim key>`; the claim key's private half is never sent here.
 */
export async function POST(request: Request) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  const blocked = await geoBlocked(request);
  if (blocked) return blocked;
  let body: Partial<CreateInput>;
  try {
    body = await request.json();
  } catch {
    return fail(new Error("Body must be JSON"), 400);
  }
  try {
    const input: CreateInput = {
      sender: String(body.sender ?? ""),
      token: String(body.token ?? ""),
      amount: String(body.amount ?? ""),
      fee: String(body.fee ?? "0"),
      nonce: String(body.nonce ?? ""),
      deadline: Number(body.deadline ?? 0),
      claimKey: String(body.claimKey ?? ""),
      senderSignature: String(body.senderSignature ?? ""),
      fromName: typeof body.fromName === "string" ? body.fromName : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
    };
    return json(await createLink(input), 0, 201);
  } catch (error) {
    return error instanceof SendError ? json({ error: error.message }, 0, error.status) : fail(error);
  }
}
