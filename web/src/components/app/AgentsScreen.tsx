"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatPrice } from "@/lib/tokens";
import { siteUrl } from "@/lib/urls";
import { parseOrder, type ParsedOrder } from "@/lib/agent-parse";
import { useBag } from "./BagStore";
import { useMarket } from "./MarketProvider";
import { CopyButton } from "./CopyButton";
import screens from "./Screens.module.css";
import styles from "./Features.module.css";

// The live MCP server (2026-12-30): remote Streamable HTTP, no key. Same config as the docs page.
// Broken over lines so it fits the half-width panel without scrolling.
const MCP_CONFIG = `{
  "mcpServers": {
    "veul": {
      "type": "http",
      "url": "https://veul.trade/mcp"
    }
  }
}`;

// Must match the tool names in lib/server/mcp-tools.ts.
const TOOLS = ["get_market", "get_swap_limits", "get_quote", "prepare_sell", "build_swap", "record_swap", "get_paybacks", "get_claim", "build_claim"];
const EXAMPLES = ["Buy $20 of NVDA if it drops 5%", "Sell 0.05 ETH of TSLA when it is up 10%", "Buy $50 of SPY"];

type Message = { id: number; from: "me" | "bot"; text: string; order?: ParsedOrder };

function describeAmount(order: ParsedOrder) {
  if (order.unit === "USD") return `$${order.amount}`;
  if (order.unit === "ETH") return `${order.amount} ETH`;
  return `${order.amount} ${order.token.symbol}`;
}

/**
 * Agents: (1) a chat that turns a sentence into a conditional order (preview only: nothing is placed or signed),
 * (2) connect your own AI agent through the live MCP server, (3) API keys (not built yet; the public API needs none).
 */
export function AgentsScreen() {
  const bag = useBag();
  const market = useMarket();
  const [messages, setMessages] = useState<Message[]>([
    { id: 0, from: "bot", text: "Tell me what to trade and when. I turn it into an order you can check before anything runs." },
  ]);
  const [draft, setDraft] = useState("");
  const chat = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chat.current?.scrollTo({ top: chat.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const send = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const result = parseOrder(clean, market.all);
    setMessages((list) => {
      const id = list.length;
      const reply: Message = result.ok
        ? { id: id + 1, from: "bot", text: "Here is the order I understood. In the live app you confirm it once, then it runs on its own.", order: result.order }
        : { id: id + 1, from: "bot", text: result.reason };
      return [...list, { id, from: "me", text: clean }, reply];
    });
    setDraft("");
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(draft);
  };

  return (
    <div className={screens.page}>
      <header className={screens.title}>
        <h1>Agents</h1>
        <p>Let an AI agent trade for you, through Veul. Every agent trade still pays you back in stock.</p>
      </header>

      <section className={styles.panel} aria-labelledby="chat-title">
        <div className={styles.panelHead}>
          <h2 id="chat-title">Order agent</h2>
          <span className={`mono ${styles.tag}`}>Preview · nothing runs</span>
        </div>
        <div className={styles.chat} ref={chat} aria-live="polite">
          {messages.map((message) => (
            <div key={message.id} className={`${styles.msg} ${message.from === "me" ? styles.me : styles.bot}`}>
              {message.text}
              {message.order && (
                <dl className={styles.order}>
                  <div>
                    <dt>Action</dt>
                    <dd>
                      {message.order.side === "buy" ? "Buy" : "Sell"} {describeAmount(message.order)} {message.order.unit !== "token" ? `of ${message.order.token.symbol}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>When</dt>
                    <dd>
                      {message.order.trigger
                        ? `price ${message.order.trigger.direction === "drops" ? "drops" : "rises"} ${message.order.trigger.percent}% from ${formatPrice(message.order.token.priceUsd)}`
                        : "now, at market"}
                    </dd>
                  </div>
                  <div>
                    <dt>Payback</dt>
                    <dd className={styles.gold}>0.25% as {bag.ticker}</dd>
                  </div>
                  <div>
                    <dt>Status</dt>
                    <dd className="mono">Not placed (preview)</dd>
                  </div>
                </dl>
              )}
            </div>
          ))}
        </div>
        <div className={styles.chips}>
          {EXAMPLES.map((example) => (
            <button key={example} type="button" onClick={() => send(example)}>
              {example}
            </button>
          ))}
        </div>
        <form className={styles.composer} onSubmit={submit}>
          <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Buy $20 of NVDA if it drops 5%" aria-label="Order in your words" />
          <button className="btn btn-main" disabled={!draft.trim()}>
            Send
          </button>
        </form>
      </section>

      <div className={styles.grid2}>
        <section className={styles.panel} aria-labelledby="mcp-title">
          <div className={styles.panelHead}>
            <h2 id="mcp-title">Connect your AI agent</h2>
            <span className={`mono ${styles.tag} ${styles.tagLive}`}>Live</span>
          </div>
          <p>
            Add Veul to Claude, Cursor or any MCP client. Your agent can read prices, quote, build swaps and claims, and check paybacks on Robinhood Chain. You still sign every
            transaction in your wallet, and agent trades earn the same 0.25%.
          </p>
          <pre className={styles.code}>{MCP_CONFIG}</pre>
          <div className={styles.chips}>
            {TOOLS.map((tool) => (
              <span key={tool}>{tool}</span>
            ))}
          </div>
          <div className={styles.actions}>
            <CopyButton value={MCP_CONFIG} label="Copy config" />
            <a className="btn btn-quiet btn-sm" href={siteUrl("/docs#agents")}>
              Agent docs
            </a>
          </div>
        </section>

        <section className={styles.panel} aria-labelledby="api-title">
          <div className={styles.panelHead}>
            <h2 id="api-title">API keys</h2>
            <span className={`mono ${styles.tag}`}>Coming soon</span>
          </div>
          <p>For bots and scripts. Each key has its own spending limit per day and can only trade from your Veul wallet. You can revoke a key any time.</p>
          <p>
            Until then, the public HTTP API works without a key:{" "}
            <a href={siteUrl("/openapi.json")} className={styles.inlineLink}>
              openapi.json
            </a>
            .
          </p>
          <ul className={styles.list}>
            <li>
              <span className={styles.grow}>
                <strong>No keys yet</strong>
                <small>Keys are created once the API is live.</small>
              </span>
            </li>
          </ul>
          <button type="button" className="btn btn-quiet" disabled>
            Create key
          </button>
        </section>
      </div>
    </div>
  );
}
