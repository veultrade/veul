import { runTool, TOOLS, type ToolOutcome } from "@/lib/server/mcp-tools";

/**
 * Veul's remote MCP server at https://veul.trade/mcp (Streamable HTTP, stateless: no sessions and no SSE stream,
 * every POST is answered with one JSON response). Written by hand instead of with the MCP SDK: the protocol
 * surface needed here (initialize, ping, tools/list, tools/call) is small, and the Worker stays free of a
 * dependency that expects Node streams.
 *
 * Paid calls follow the x402 MCP transport: a tool call over the free limit returns isError with the
 * PaymentRequired object, and a retry carries the payment in params._meta["x402/payment"].
 */

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER_INFO = { name: "veul", title: "Veul", version: "1.0.0", websiteUrl: "https://veul.trade/docs#agents" };
const INSTRUCTIONS = [
  "Veul is a swap app on Robinhood Chain (chain id 4663) that routes through Uniswap and pays 0.25% of every trade back as stock (NVDA, SPY, TSLA or GOOGL), claimable daily.",
  "Flow: get_quote, then build_swap (sells call prepare_sell first), sign and send the returned tx with your own wallet, then record_swap with the hash. Later, get_claim and build_claim.",
  "Veul never holds keys and never sends transactions. One trade is capped (see get_swap_limits).",
  "Requests are free up to a per-minute limit; past it a tool returns an x402 PaymentRequired (USDG on eip155:4663) that you can pay to continue.",
].join(" ");

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Max-Age": "86400",
};

function reply(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { ...CORS, ...(body === null ? {} : { "Content-Type": "application/json" }), "Cache-Control": "no-store" },
  });
}

const result = (id: RpcMessage["id"], value: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result: value });
const error = (id: RpcMessage["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** A route answer as an MCP tool result. A 402 becomes the x402 PaymentRequired shape (structuredContent + text). */
function toolResult(name: string, outcome: ToolOutcome) {
  const meta = outcome.paymentResponse ? { _meta: { "x402/payment-response": outcome.paymentResponse } } : {};
  if (outcome.status === 402) {
    const required = { ...(outcome.data as Record<string, unknown>), resource: { url: `mcp://tool/${name}`, description: `Veul tool ${name}`, mimeType: "application/json" } };
    return { isError: true, structuredContent: required, content: [{ type: "text", text: JSON.stringify(required) }], ...meta };
  }
  const data = outcome.data && typeof outcome.data === "object" && !Array.isArray(outcome.data) ? (outcome.data as Record<string, unknown>) : { value: outcome.data };
  return { isError: !outcome.ok, structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }], ...meta };
}

async function handle(message: RpcMessage, incoming: Request) {
  const { id, method, params = {} } = message;
  switch (method) {
    case "initialize": {
      const requested = String(params.protocolVersion ?? "");
      return result(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const name = String(params.name ?? "");
      const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
      const meta = params._meta && typeof params._meta === "object" ? (params._meta as Record<string, unknown>) : {};
      try {
        const outcome = await runTool(name, args, { incoming, payment: meta["x402/payment"] });
        if (!outcome) return error(id, -32602, `Unknown tool: ${name}`);
        return result(id, toolResult(name, outcome));
      } catch {
        return result(id, { isError: true, content: [{ type: "text", text: "The tool failed unexpectedly. Try again in a moment." }] });
      }
    }
    default:
      return error(id, -32601, `Method not found: ${method}`);
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply(error(null, -32700, "Parse error"), 400);
  }
  const messages = (Array.isArray(body) ? body : [body]) as RpcMessage[];
  if (messages.length === 0 || messages.length > 20 || messages.some((m) => !m || typeof m !== "object" || m.jsonrpc !== "2.0")) {
    return reply(error(null, -32600, "Invalid request"), 400);
  }
  // Notifications and client responses (no method or no id) need no answer.
  const requests = messages.filter((m) => typeof m.method === "string" && m.id !== undefined);
  if (requests.length === 0) return reply(null, 202);
  const answers = await Promise.all(requests.map((m) => handle(m, request)));
  return reply(Array.isArray(body) ? answers : answers[0]);
}

/** No server-to-client stream: stateless servers answer GET with 405 (MCP Streamable HTTP). */
export function GET() {
  return new Response("This MCP server takes JSON-RPC over POST. See https://veul.trade/docs#agents", {
    status: 405,
    headers: { ...CORS, Allow: "POST, OPTIONS" },
  });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
