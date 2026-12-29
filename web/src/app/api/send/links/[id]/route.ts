import { fail, json, rateLimited } from "@/lib/server/http";
import { readLink } from "@/lib/server/send";

/**
 * GET /api/send/links/<id>[?viewer=0x…]: what the gift is and whether it can be claimed right now. Who claimed it and
 * the transaction come back only when `viewer` is that wallet (the claim page asks with the signed-in address).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  try {
    const viewer = new URL(request.url).searchParams.get("viewer") ?? undefined;
    const link = await readLink((await params).id, viewer);
    return link ? json(link) : json({ error: "This link does not exist." }, 0, 404);
  } catch (error) {
    return fail(error);
  }
}
