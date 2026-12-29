import { fail, json, rateLimited } from "@/lib/server/http";
import { readLink } from "@/lib/server/send";

/** GET /api/send/links/<id>: what the gift is and whether it can be claimed right now. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  try {
    const link = await readLink((await params).id);
    return link ? json(link) : json({ error: "This link does not exist." }, 0, 404);
  } catch (error) {
    return fail(error);
  }
}
