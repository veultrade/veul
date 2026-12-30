import "server-only";
import allowlist from "@/data/stock-allowlist.json";
import { GET as claimGet, POST as claimPost } from "@/app/api/claim/route";
import { POST as recordPost } from "@/app/api/ledger/record/route";
import { GET as ledgerGet } from "@/app/api/ledger/route";
import { GET as marketGet } from "@/app/api/market/route";
import { GET as quoteGet } from "@/app/api/quote/route";
import { GET as swapGet, POST as swapPost } from "@/app/api/swap/route";
import type { MarketResponse, MarketToken } from "@/lib/market";
import { decodeHeader, encodeHeader } from "./x402";

/**
 * The tools of the Veul MCP server (app/mcp/route.ts). Each tool calls the same route handler as the REST API,
 * so validation, the per-trade cap, rate limits and x402 behave exactly as they do over HTTP. No tool signs or
 * sends anything: swap and claim tools return unsigned transactions for the agent's own wallet.
 */

type Json = Record<string, unknown>;
type Handler = (request: Request) => Promise<Response>;

export type ToolContext = {
  /** The MCP HTTP request, for the caller's IP and country (rate limits, region check) and the base URL. */
  incoming: Request;
  /** x402 payment from params._meta["x402/payment"], forwarded as a PAYMENT-SIGNATURE header. */
  payment?: unknown;
};

export type ToolOutcome = { ok: boolean; status: number; data: unknown; paymentResponse?: unknown };

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  annotations: { readOnlyHint: boolean; destructiveHint: false; idempotentHint: boolean; openWorldHint: true };
  run: (args: Json, context: ToolContext) => Promise<ToolOutcome>;
};

const FORWARDED_HEADERS = ["cf-connecting-ip", "cf-ipcountry", "x-veul-geo-test", "x-veul-limit-test", "user-agent"];

/** Calls a route handler with a request built from the MCP call, carrying the caller's headers and payment. */
async function callRoute(handler: Handler, context: ToolContext, path: string, body?: Json): Promise<ToolOutcome> {
  const headers = new Headers({ Accept: "application/json" });
  for (const name of FORWARDED_HEADERS) {
    const value = context.incoming.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (context.payment) headers.set("PAYMENT-SIGNATURE", encodeHeader(context.payment));
  if (body) headers.set("Content-Type", "application/json");
  const request = new Request(new URL(path, context.incoming.url), { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
  const response = await handler(request);
  const data = await response.json().catch(() => ({ error: `Unexpected answer (HTTP ${response.status})` }));
  const settlement = response.headers.get("PAYMENT-RESPONSE");
  return {
    ok: response.ok,
    status: response.status,
    data,
    paymentResponse: settlement ? decodeHeader(settlement) : undefined,
  };
}

const STOCKS = (allowlist.tokens as { symbol: string; address: string; pool?: unknown }[]).filter((t) => t.pool);
const PAYBACK_TICKERS = ["NVDA", "SPY", "TSLA", "GOOGL"];

/** A stock ticker ("NVDA") or a token contract address, as a contract address. */
function tokenAddress(token: unknown): string {
  const value = String(token ?? "").trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return value;
  const stock = STOCKS.find((s) => s.symbol.toUpperCase() === value.toUpperCase());
  if (!stock) throw new ToolInputError(`Unknown token "${value}". Use a stock ticker from get_market or a contract address.`);
  return stock.address;
}

class ToolInputError extends Error {}

const query = (params: Record<string, unknown>) =>
  new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)])).toString();

/** The market answer trimmed to what an agent needs: no images, safety blobs or pool internals beyond the route. */
function slimToken(token: MarketToken) {
  return {
    symbol: token.symbol,
    name: token.name,
    address: token.address,
    decimals: token.decimals,
    priceUsd: token.priceUsd,
    change24h: token.change24h,
    liquidityUsd: token.liquidity,
    volume24hUsd: token.volume24h,
    tradable: Boolean(token.pool),
  };
}

const ACCOUNT = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$", description: "The wallet address that will sign and send the transaction." };
const TOKEN = { type: "string", description: 'A stock ticker such as "NVDA", or a token contract address on Robinhood Chain.' };
const SIDE = { type: "string", enum: ["buy", "sell"], description: "buy: pay ETH, get the token. sell: pay the token, get ETH." };
const AMOUNT = { type: "string", pattern: "^\\d{1,12}(\\.\\d{1,18})?$", description: "Decimal amount of what you pay: ETH for a buy, the token for a sell." };
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export const TOOLS: Tool[] = [
  {
    name: "get_market",
    title: "Market prices",
    description:
      "Live prices on Robinhood Chain: the stock tokens issued by Robinhood (priced from their Uniswap pools), the four stocks a payback can be claimed in, ETH in USD, and optionally trending or new tokens.",
    inputSchema: {
      type: "object",
      properties: { list: { type: "string", enum: ["stocks", "trending", "new"], default: "stocks", description: "Which token list to return." } },
      additionalProperties: false,
    },
    annotations: read,
    async run(args, context) {
      const outcome = await callRoute(marketGet, context, "/api/market");
      if (!outcome.ok) return outcome;
      const market = outcome.data as MarketResponse;
      const list = args.list === "trending" ? market.trending : args.list === "new" ? market.fresh : market.stocks;
      return {
        ...outcome,
        data: {
          updatedAt: market.updatedAt,
          ethUsd: market.ethUsd,
          paybackStocks: market.paybacks,
          tokens: list.slice(0, 30).map(slimToken),
        },
      };
    },
  },
  {
    name: "get_swap_limits",
    title: "Swap limits",
    description: "Whether real swaps are open for a wallet, and the largest trade allowed (in ETH).",
    inputSchema: { type: "object", properties: { account: ACCOUNT }, additionalProperties: false },
    annotations: read,
    run: (args, context) => callRoute(swapGet, context, `/api/swap?${query({ account: args.account })}`),
  },
  {
    name: "get_quote",
    title: "Quote a swap",
    description:
      "An onchain quote through Uniswap with Veul's 0.5% fee included. 0.25% of every swap comes back to the trader as stock, claimable daily.",
    inputSchema: { type: "object", properties: { token: TOKEN, side: SIDE, amount: AMOUNT }, required: ["token", "side", "amount"], additionalProperties: false },
    annotations: read,
    run: (args, context) => callRoute(quoteGet, context, `/api/quote?${query({ token: tokenAddress(args.token), side: args.side, amount: args.amount })}`),
  },
  {
    name: "prepare_sell",
    title: "Prepare a sell",
    description:
      "Sells only, before build_swap: returns an approval transaction to send first if Permit2 is not yet approved, and the Permit2 permit (EIP-712) the wallet must sign. Pass the permit and signature to build_swap.",
    inputSchema: { type: "object", properties: { account: ACCOUNT, token: TOKEN, amount: AMOUNT }, required: ["account", "token", "amount"], additionalProperties: false },
    annotations: read,
    run: (args, context) =>
      callRoute(swapPost, context, "/api/swap", { step: "prepare", side: "sell", account: args.account, token: tokenAddress(args.token), amount: args.amount }),
  },
  {
    name: "build_swap",
    title: "Build a swap transaction",
    description:
      "The Uniswap Universal Router transaction for a swap, already simulated from the account. It is not sent: the agent's wallet signs and sends `tx`, then calls record_swap with the transaction hash so the payback is counted.",
    inputSchema: {
      type: "object",
      properties: {
        account: ACCOUNT,
        token: TOKEN,
        side: SIDE,
        amount: AMOUNT,
        slippage_bps: { type: "integer", minimum: 10, maximum: 2000, default: 300, description: "Largest price move accepted, in basis points." },
        expected_out: { type: "string", description: "Optional: amountOut from get_quote. The build fails if the price moved more than the slippage since." },
        permit: { type: "object", description: "Sells: the permit from prepare_sell." },
        signature: { type: "string", description: "Sells: the wallet's EIP-712 signature of the permit." },
      },
      required: ["account", "token", "side", "amount"],
      additionalProperties: false,
    },
    annotations: read,
    run: (args, context) =>
      callRoute(swapPost, context, "/api/swap", {
        step: "build",
        account: args.account,
        token: tokenAddress(args.token),
        side: args.side,
        amount: args.amount,
        slippageBps: args.slippage_bps,
        expectedOut: args.expected_out,
        permit: args.permit,
        signature: args.signature,
      }),
  },
  {
    name: "record_swap",
    title: "Record a swap",
    description:
      "Reports a confirmed swap so its 0.25% payback is counted. Veul checks the transaction onchain, so any hash can be sent. Status recorded or already: done; pending: retry in a few seconds; rejected: the swap does not qualify.",
    inputSchema: { type: "object", properties: { tx_hash: { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" } }, required: ["tx_hash"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async run(args, context) {
      const outcome = await callRoute(recordPost, context, "/api/ledger/record", { txHash: args.tx_hash });
      // 202 (not confirmed yet) and 422 (does not qualify) are answers, not tool failures.
      return { ...outcome, ok: outcome.ok || outcome.status === 422 };
    },
  },
  {
    name: "get_paybacks",
    title: "Paybacks of a wallet",
    description: "The verified swaps of a wallet and its payback totals in USDG (public onchain data).",
    inputSchema: { type: "object", properties: { account: { ...ACCOUNT, description: "Any wallet address." } }, required: ["account"], additionalProperties: false },
    annotations: read,
    run: (args, context) => callRoute(ledgerGet, context, `/api/ledger?${query({ account: args.account })}`),
  },
  {
    name: "get_claim",
    title: "What a wallet can claim",
    description:
      "USDG the wallet can claim now (paybacks are added to the claims contract once a day, around 00:00 UTC) and roughly how much of a stock it buys. Claiming into a stock needs at least 1 USDG.",
    inputSchema: {
      type: "object",
      properties: { account: { ...ACCOUNT, description: "Any wallet address." }, ticker: { type: "string", enum: PAYBACK_TICKERS, default: "NVDA" } },
      required: ["account"],
      additionalProperties: false,
    },
    annotations: read,
    run: (args, context) => callRoute(claimGet, context, `/api/claim?${query({ account: args.account, ticker: args.ticker ?? "NVDA" })}`),
  },
  {
    name: "build_claim",
    title: "Build a claim transaction",
    description:
      'The transaction that claims the wallet\'s paybacks into a stock (or "USDG" to take the dollars), simulated from the wallet first. The wallet signs and sends it.',
    inputSchema: {
      type: "object",
      properties: {
        account: ACCOUNT,
        ticker: { type: "string", enum: [...PAYBACK_TICKERS, "USDG"] },
        slippage_bps: { type: "integer", minimum: 10, maximum: 500, default: 100 },
      },
      required: ["account", "ticker"],
      additionalProperties: false,
    },
    annotations: read,
    run: (args, context) => callRoute(claimPost, context, "/api/claim", { account: args.account, ticker: args.ticker, slippageBps: args.slippage_bps }),
  },
];

/** Runs a tool. Bad input comes back as a tool error the model can read and correct. */
export async function runTool(name: string, args: Json, context: ToolContext): Promise<ToolOutcome | null> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return null;
  try {
    return await tool.run(args, context);
  } catch (error) {
    if (error instanceof ToolInputError) return { ok: false, status: 400, data: { error: error.message } };
    throw error;
  }
}
