import { fail, json, rateLimited } from "@/lib/server/http";
import { sendSetup } from "@/lib/server/send";

/** GET /api/send/setup: whether Veul Send is live, the contract to sign for, the fee policy and the listed stocks. */
export async function GET(request: Request) {
  const limited = await rateLimited(request);
  if (limited) return limited;
  try {
    return json(await sendSetup(), 30);
  } catch (error) {
    return fail(error);
  }
}
