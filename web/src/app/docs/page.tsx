import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { CONTACT_EMAIL, GITHUB_URL, SiteShell, X_HANDLE, X_URL } from "@/components/landing/SiteShell";
import { FAQS } from "@/components/landing/faqs";
import { APP_URL, appUrl } from "@/lib/urls";
import styles from "./docs.module.css";

export const metadata: Metadata = {
  title: "Docs · Veul",
  description: "How Veul works: getting started, fees and limits, safety, contract addresses, agent access (MCP, API, x402), FAQ and changelog.",
};

/**
 * One reading page for everything a trader (or an agent) needs to check before trusting Veul: how to start, how a
 * payback moves from a swap to a claim, the limits, what can go wrong, the addresses and what changed. Every figure
 * here matches the code: fee and payback in lib/server/ledger.ts, the trade cap in wrangler.jsonc (SWAP_CAP_ETH),
 * the payout budget in contracts/src/VeulClaimsV3.sol. Update this page with them.
 */

const BLOCKSCOUT = "https://robinhoodchain.blockscout.com";

const SECTIONS = [
  { id: "start", label: "Get started" },
  { id: "how", label: "How it works" },
  { id: "limits", label: "Fees and limits" },
  { id: "safety", label: "Safety and risks" },
  { id: "contracts", label: "Contracts" },
  { id: "agents", label: "For agents" },
  { id: "faq", label: "FAQ" },
  { id: "changelog", label: "Changelog" },
];

const FLOW = [
  { step: "Swap", text: "You swap through Uniswap and sign it. The 0.5% fee is paid in ETH in the same transaction." },
  { step: "Record", text: "Veul checks the swap onchain and records 0.25% of the trade, in USDG, as owed to your wallet." },
  { step: "Post", text: "Once a day, a root of every wallet's total is posted to the claims contract, which must hold the USDG for it." },
  { step: "Claim", text: "You claim what is new, as USDG or swapped into a stock in the same transaction. It lands in your wallet." },
];

const CONTRACTS = [
  { name: "Veul claims (VeulClaimsV3)", address: "0xee03b98faf05014f699258cd651b2b7eddb54009", source: `${GITHUB_URL}/blob/main/contracts/src/VeulClaimsV3.sol` },
  { name: "Uniswap Universal Router", address: "0x8876789976decbfcbbbe364623c63652db8c0904" },
  { name: "Permit2 (Uniswap)", address: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
  { name: "USDG (paybacks are counted in it)", address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" },
];

const MCP_CONFIG = `{
  "mcpServers": {
    "veul": { "type": "http", "url": "https://veul.trade/mcp" }
  }
}`;

const AGENT_TOOLS = [
  { name: "get_market", text: "Live stock token prices, the four payback stocks and ETH in USD." },
  { name: "get_quote", text: "An onchain Uniswap quote with the 0.5% fee included." },
  { name: "build_swap", text: "The swap transaction, simulated from your wallet. Sells call prepare_sell first for the Permit2 signature." },
  { name: "record_swap", text: "Report the confirmed hash so the 0.25% payback is counted." },
  { name: "get_claim", text: "What a wallet can claim now, and how much stock it buys." },
  { name: "build_claim", text: "The claim transaction, into a stock or as USDG." },
];

const CHANGELOG = [
  {
    date: "30 December 2026",
    title: "Agent access",
    text: "A remote MCP server at veul.trade/mcp, an OpenAPI description of the public API, llms.txt, and x402 payments for requests past the free limit.",
  },
  {
    date: "29 December 2026",
    title: "Public launch",
    text: "Real swaps open to every wallet, at most 0.5 ETH per trade for now. Terms and Privacy published, docs added, new slogan.",
  },
  {
    date: "26 November 2026",
    title: "Claims v3 (preview, team wallet only)",
    text: "A shared payout budget that limits what can leave the claims contract per day, checked daily roots, and a 30-minute average ETH price.",
  },
  { date: "26 November 2026", title: "Daily claims (preview)", text: "Paybacks posted once a day by a limited poster key, instead of weekly by hand." },
  { date: "25 November 2026", title: "First claims contract (preview)", text: "Paybacks claimable onchain as USDG or as a stock token." },
];

function short(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export default function DocsPage() {
  return (
    <SiteShell>
      <main className={styles.page}>
        <aside className={styles.toc} aria-label="On this page">
          <p>On this page</p>
          <ul>
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`}>{section.label}</a>
              </li>
            ))}
          </ul>
        </aside>

        <article className={styles.body}>
          <h1>Docs</h1>
          <p className={styles.lead}>
            Veul is the swap app on Robinhood Chain that pays you back in stocks. This page covers how it works, what it costs, what can go wrong and how agents can use it. Last updated 30
            December 2026.
          </p>

          <section id="start">
            <h2>Get started</h2>
            <ol className={styles.steps}>
              <li>
                Open <a href={APP_URL}>app.veul.trade</a> and log in with email, Google or a wallet. You need a little ETH on Robinhood Chain for gas.
              </li>
              <li>Pick a token and an amount. Before you sign you see the 0.5% fee, the route and the least you will get.</li>
              <li>Sign the swap in your wallet. Your payback is recorded once the swap is confirmed onchain.</li>
              <li>Wait for the daily post, shortly after 00:00 UTC. From then on the payback is claimable.</li>
              <li>
                Open your <a href={appUrl("/bag")}>stock bag</a> and claim, as USDG or as NVDA, SPY, TSLA or GOOGL, in one transaction you sign.
              </li>
            </ol>
          </section>

          <section id="how">
            <h2>How it works</h2>
            <ol className={styles.flow} aria-label="From a swap to a claim">
              {FLOW.map((item, index) => (
                <li key={item.step}>
                  <span>0{index + 1}</span>
                  <h3>{item.step}</h3>
                  <p>{item.text}</p>
                </li>
              ))}
            </ol>
            <p>
              The USD value of a trade uses the 30-minute average ETH price of the main ETH/USDG pool, so one block&apos;s price cannot inflate a payback. The daily
              root lists each wallet&apos;s running total, so a claim always pays the difference between that total and what the wallet already claimed. Nothing is
              lost if you claim late.
            </p>
          </section>

          <section id="limits">
            <h2>Fees and limits</h2>
            <dl className={styles.facts}>
              <div>
                <dt>Fee</dt>
                <dd>0.5% of each swap, in ETH, shown before you sign. Uniswap pool fees and gas are separate.</dd>
              </div>
              <div>
                <dt>Payback</dt>
                <dd>0.25% of the trade, in USDG, half of the fee.</dd>
              </div>
              <div>
                <dt>Per trade</dt>
                <dd>At most 0.5 ETH for now, and at most 25 USDG back (the payback on a $10,000 trade).</dd>
              </div>
              <div>
                <dt>Claiming</dt>
                <dd>Any amount as USDG. A claim into a stock needs at least 1 USDG.</dd>
              </div>
              <div>
                <dt>Expiry</dt>
                <dd>None. Paybacks stay claimable.</dd>
              </div>
              <div>
                <dt>Daily payout</dt>
                <dd>The claims contract pays out a set amount per day across all users. On a busy day a claim may be paid in part; the rest opens as the limit refills.</dd>
              </div>
            </dl>
          </section>

          <section id="safety">
            <h2>Safety and risks</h2>
            <h3>Who holds what</h3>
            <ul>
              <li>Veul never holds your tokens or your keys. You sign every swap and every claim in your own wallet.</li>
              <li>The app checks the route before you sign: the swap goes through the Uniswap Universal Router with a least-you-get amount set.</li>
              <li>
                The owner funds the claims contract with USDG. A separate poster key, kept on a server, can only post the daily root, with a cap per root and a
                minimum time between roots, and none while paused.
              </li>
              <li>
                A root is accepted only if the contract holds enough USDG for every total in it, and the owner can never take out USDG that is still claimable.
              </li>
              <li>
                If the poster key were stolen, the shared payout budget still limits what can leave the contract per day, and the owner can pause it.
              </li>
            </ul>
            <h3>What can go wrong</h3>
            <ul>
              <li>Memecoins can lose all of their value. Stock tokens follow their stocks down as well as up, and their issuer can pause them.</li>
              <li>The daily post can be late, and a busy day can hit the payout limit. Your payback stays owed either way.</li>
              <li>The contracts have had internal reviews and tests, not an external audit yet. Smart contracts can have bugs.</li>
              <li>Veul is not offered to US persons or in restricted regions. See the <a href="/terms">terms</a>.</li>
            </ul>
          </section>

          <section id="contracts">
            <h2>Contracts</h2>
            <p>
              All on Robinhood Chain (chain ID 4663). The code is public at <a href={GITHUB_URL}>github.com/veultrade/veul</a>.
            </p>
            <div className={styles.contracts}>
              {CONTRACTS.map((contract) => (
                <div key={contract.address} className={styles.contract}>
                  <span>{contract.name}</span>
                  <code title={contract.address}>{short(contract.address)}</code>
                  <span className={styles.contractLinks}>
                    <a href={`${BLOCKSCOUT}/address/${contract.address}`} target="_blank" rel="noreferrer">
                      Blockscout <ArrowUpRight aria-hidden="true" size={14} strokeWidth={1.75} />
                    </a>
                    {contract.source && (
                      <a href={contract.source} target="_blank" rel="noreferrer">
                        Source <ArrowUpRight aria-hidden="true" size={14} strokeWidth={1.75} />
                      </a>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section id="agents">
            <h2>For agents</h2>
            <p>
              AI agents can use Veul the same way the app does: read prices, quote, build a swap or a claim, and record it. Veul only returns unsigned transactions.
              Your agent signs and sends them with its own wallet, and every trade stays under the same per-trade limit.
            </p>
            <h3>MCP server</h3>
            <p>
              Add <code>https://veul.trade/mcp</code> to any MCP client (Streamable HTTP, no login). For example, in a client that reads <code>mcpServers</code>:
            </p>
            <pre className={styles.code}>
              <code>{MCP_CONFIG}</code>
            </pre>
            <dl className={`${styles.facts} ${styles.tools}`}>
              {AGENT_TOOLS.map((tool) => (
                <div key={tool.name}>
                  <dt>{tool.name}</dt>
                  <dd>{tool.text}</dd>
                </div>
              ))}
            </dl>
            <h3>HTTP API</h3>
            <p>
              The same calls are plain JSON over HTTP, described in <a href="/openapi.json">openapi.json</a>. A short summary for language models is at{" "}
              <a href="/llms.txt">llms.txt</a>. The flow is quote, build, sign and send, then record: <code>GET /api/quote</code>, <code>POST /api/swap</code>,
              your wallet, <code>POST /api/ledger/record</code>.
            </p>
            <h3>Limits and x402</h3>
            <p>
              Requests are free up to a per-minute limit for each IP. Past it, the API answers <code>402 Payment Required</code> with an x402 price instead of
              making you wait: 0.01 USDG per request on Robinhood Chain (<code>eip155:4663</code>). Your agent signs a USDG transfer authorization (EIP-3009,
              no gas), sends it in the <code>PAYMENT-SIGNATURE</code> header, and the request is served once the payment settles. Over MCP the price comes back as
              a tool result and the payment goes in <code>_meta[&quot;x402/payment&quot;]</code>. Under the limit nothing is charged.
            </p>
          </section>

          <section id="faq">
            <h2>FAQ</h2>
            <dl className={styles.faq}>
              {FAQS.map((item) => (
                <div key={item.q}>
                  <dt>{item.q}</dt>
                  <dd>{item.a}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section id="changelog">
            <h2>Changelog</h2>
            <ol className={styles.changelog}>
              {CHANGELOG.map((entry) => (
                <li key={`${entry.date}-${entry.title}`}>
                  <time>{entry.date}</time>
                  <div>
                    <h3>{entry.title}</h3>
                    <p>{entry.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <p className={styles.contact}>
            Questions, or found a bug? Write to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> or follow <a href={X_URL}>{X_HANDLE}</a> on X
            for updates.
          </p>
        </article>
      </main>
    </SiteShell>
  );
}
