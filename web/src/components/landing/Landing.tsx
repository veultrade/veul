import { ArrowRight, ArrowUpRight } from "lucide-react";
import { appUrl } from "@/lib/urls";
import { Estimator } from "./Estimator";
import { FAQS } from "./faqs";
import { Reveal } from "./Motion";
import { PlanetDots } from "./PlanetDots";
import { ProductShot } from "./ProductShot";
import { StockBack } from "./StockBack";
import { Button, SiteShell } from "./SiteShell";
import styles from "./Landing.module.css";

/**
 * The landing in the Elyx look (2026-12-23). The hero is one "day" gradient, black into navy, blue, sky and
 * white, with a dotted planet horizon and the product window sitting across the change, so the dark hero flows
 * into the white section below. Then: white feature tiles, a marine "how it works" band under a sky glow, the
 * other live features on white, the stocks on black, the FAQ on white, a closing call and the dusk footer. Sections rise in as they scroll into view.
 * The v3 halftone landing is kept in components/v3.
 */

const CLAIMS_CONTRACT = "0xee03b98faf05014f699258cd651b2b7eddb54009";
const BLOCKSCOUT = "https://robinhoodchain.blockscout.com";
const LAUNCH_STOCKS = ["NVDA", "SPY", "TSLA", "GOOGL"];

const STEPS = [
  { title: "Swap any token", text: "Memecoins, ETH or stock tokens, through Uniswap pools on Robinhood Chain. You see the fee and the least you get before you sign.", prompt: "swap 0.25 ETH to NVDA" },
  { title: "Earn 0.25% of the trade", text: "Half of the 0.5% fee is recorded as your payback once the swap is confirmed onchain. One trade earns up to 25 USDG.", prompt: "payback +$2.23 recorded" },
  { title: "Own the stock", text: "Paybacks are posted once a day. Claim them as USDG, or swapped into the stock you picked, in one transaction you sign.", prompt: "claim 0.0123 NVDA" },
];

// Sample swaps for the rolling receipts in the first tile (0.25% of each volume).
const RECEIPTS = [
  { from: "BONK", volume: "$740", back: "+$1.85" },
  { from: "ETH", volume: "$2,400", back: "+$6.00" },
  { from: "PEPE", volume: "$310", back: "+$0.78" },
  { from: "WIF", volume: "$1,120", back: "+$2.80" },
  { from: "MOG", volume: "$560", back: "+$1.40" },
];

// The daily job, as status lines that play in order (what really runs each night).
const JOB = ["Reading today's swaps", "Checking every fee onchain", "Posting the daily root"];

// Seven sample days of paybacks; heights are the share of the tallest day.
const DAYS = [38, 62, 45, 80, 100, 54, 70];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// The other live features, beyond the payback (2026-12-30). Only what works today: Rewards and the order
// agent stay off the landing until they are live.
const MORE = [
  {
    title: "Send stock with a link",
    text: "Gift a stock token to anyone. They sign in with email or Google and it moves from your wallet to theirs, with no gas for either of you.",
    facts: [
      ["They sign in with", "Email or Google"],
      ["Gas", "None"],
      ["Until claimed", "Cancel any time"],
    ],
    href: appUrl("/send"),
    cta: "Send stock",
  },
  {
    title: "Check a token before you swap",
    text: "Every token in Markets carries a risk check, so you see who holds it and how it trades before you sign.",
    facts: [
      ["Honeypot", "Checked"],
      ["Top 10 holders", "Share shown"],
      ["Snipers, bundled buys", "Counted"],
    ],
    href: appUrl(),
    cta: "Open Markets",
  },
  {
    title: "Built for AI agents",
    text: "Agents can read prices, quote, build swaps and check paybacks through Veul. You still sign every swap, and agent trades earn the same 0.25%.",
    facts: [
      ["MCP server", "veul.trade/mcp"],
      ["HTTP API", "OpenAPI 3.1"],
      ["Past the free limit", "0.01 USDG, x402"],
    ],
    href: "/docs#agents",
    cta: "Read the agent docs",
  },
] as const;

/** Stagger index for .rise children, read by the CSS as --i. */
const at = (index: number) => ({ "--i": index }) as React.CSSProperties;

function StockLogo({ ticker }: { ticker: string }) {
  return (
    <span className={styles.stockLogo}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small static logos from /public */}
      <img src={`/stocks/${ticker}.png`} alt="" width={26} height={26} />
    </span>
  );
}

export function Landing() {
  return (
    <SiteShell heroCta>
      <main>
        {/* ---------- Hero: the day gradient ---------- */}
        <section className={styles.hero}>
          <div className={styles.planet} aria-hidden="true">
            <PlanetDots className={styles.planetDots} horizon={0.5} />
          </div>

          <div className={styles.container}>
            {/* One focus: the slogan, the line that says what Veul is, and one button. The proof for each slogan word
                sits right under it, quiet, in three columns (launch guide rule). */}
            <div className={styles.heroCenter}>
              <h1 className={styles.heroTitle}>Swap. Earn. Own.</h1>
              <p className={styles.heroLead}>The swap app on Robinhood Chain that pays you back in stocks.</p>
              <div className={styles.heroActions}>
                <Button id="hero-cta" href={appUrl()} icon>
                  Go to app
                </Button>
              </div>
              <dl className={styles.heroProof}>
                <div>
                  <dt>Swap</dt>
                  <dd>
                    <a href={appUrl()}>Any token, through Uniswap</a>
                  </dd>
                </div>
                <div>
                  <dt>Earn</dt>
                  <dd>
                    <a href={appUrl("/activity")}>0.25% of every trade, onchain</a>
                  </dd>
                </div>
                <div>
                  <dt>Own</dt>
                  <dd>
                    <a href={`${BLOCKSCOUT}/address/${CLAIMS_CONTRACT}`} target="_blank" rel="noreferrer">
                      Claimed daily as stock
                    </a>
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          <div className={styles.heroShot}>
            <ProductShot />
          </div>
        </section>

        {/* ---------- Features on white ---------- */}
        <Reveal as="section" className={styles.sectionWhite} data-tone="light" id="estimate">
          <div className={styles.container}>
            <header className={`${styles.sectionHeader} ${styles.rise}`}>
              <h2 className={styles.sectionTitle}>Every swap earns you stock</h2>
              <p className={styles.lead}>
                A swap fee is usually gone the moment you sign. Veul keeps half of it for you, records it onchain and pays it out as a stock token you own.
              </p>
            </header>

            <div className={styles.features}>
              <article className={`${styles.tile} ${styles.tileLagoon} ${styles.rise}`} style={at(1)}>
                <div className={styles.tileCopy}>
                  <h3>0.25% of every trade</h3>
                  <p>Half the 0.5% fee comes back to you, on memecoins, ETH and stocks alike.</p>
                </div>
                <div className={styles.rateRow}>
                  <p className={styles.bigRate}>
                    0.25<span>%</span>
                  </p>
                  <div className={styles.receipts} aria-label="Sample paybacks">
                    <div className={styles.receiptTrack}>
                      {[...RECEIPTS, ...RECEIPTS].map((receipt, index) => (
                        <div key={index} className={styles.receipt} aria-hidden={index >= RECEIPTS.length || undefined}>
                          <span className={styles.receiptToken}>{receipt.from.slice(0, 1)}</span>
                          <span>
                            {receipt.from} swap <small>{receipt.volume}</small>
                          </span>
                          <b>{receipt.back}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </article>

              <article className={`${styles.tile} ${styles.rise}`} style={at(2)}>
                <div className={styles.tileCopy}>
                  <h3>Claimed daily</h3>
                  <p>Every night the day&apos;s paybacks are checked and posted. Claim whenever you like.</p>
                </div>
                <div className={styles.job} aria-label="What the daily job does">
                  {JOB.map((line, index) => (
                    <p key={line} className={styles.jobLine} style={at(index)}>
                      {line}…
                    </p>
                  ))}
                  <p className={`${styles.jobLine} ${styles.jobDone}`} style={at(3)}>
                    Done
                  </p>
                </div>
                <div className={styles.days} aria-label="Sample week of paybacks">
                  {DAYS.map((height, index) => (
                    <span key={DAY_NAMES[index]} className={styles.day} style={at(index)}>
                      <i style={{ height: `${height}%` }} />
                      <small>{DAY_NAMES[index]}</small>
                    </span>
                  ))}
                </div>
              </article>

              <article className={`${styles.tile} ${styles.rise}`} style={at(3)}>
                <div className={styles.tileCopy}>
                  <h3>You sign every swap, and anyone can check</h3>
                  <p>Your tokens stay in your wallet. Veul checks the route before you sign, and pays from a public claims contract with daily limits.</p>
                </div>
                <div className={styles.signRow}>
                  <dl className={styles.checks}>
                    <div>
                      <dt>Router</dt>
                      <dd>Uniswap</dd>
                    </div>
                    <div>
                      <dt>Fee</dt>
                      <dd>0.5%, shown first</dd>
                    </div>
                    <div>
                      <dt>Least you get</dt>
                      <dd>Set before you sign</dd>
                    </div>
                  </dl>
                  <a className={styles.contract} href={`${BLOCKSCOUT}/address/${CLAIMS_CONTRACT}`} target="_blank" rel="noreferrer">
                    <small>Claims contract</small>
                    <span>
                      {CLAIMS_CONTRACT.slice(0, 10)}…{CLAIMS_CONTRACT.slice(-6)}
                    </span>
                    <em>
                      View on Blockscout <ArrowUpRight aria-hidden="true" size={14} strokeWidth={1.75} />
                    </em>
                  </a>
                </div>
              </article>

              <article className={`${styles.tile} ${styles.rise}`} style={at(4)}>
                <div className={styles.tileCopy}>
                  <h3>Pick your stock</h3>
                  <p>Real stock tokens on Robinhood Chain, priced onchain. Change your pick at any time.</p>
                </div>
                <div className={styles.stockGrid}>
                  {LAUNCH_STOCKS.map((ticker) => (
                    <span key={ticker} className={styles.stockItem}>
                      <StockLogo ticker={ticker} />
                      {ticker}
                    </span>
                  ))}
                </div>
              </article>

              <article className={`${styles.tile} ${styles.tileWide} ${styles.rise}`} style={at(5)}>
                <div className={styles.tileCopy}>
                  <h3>How much could come back?</h3>
                  <p>Set your monthly trading volume. Paybacks are 0.25% of it, paid in the stock you pick.</p>
                </div>
                <Estimator />
              </article>
            </div>
          </div>
        </Reveal>

        {/* ---------- How it works: marine under a sky glow ---------- */}
        <Reveal as="section" className={styles.anywhere} id="how">
          {/* The band's pale sky top counts as light for the header's tone. */}
          <div className={styles.skyTone} data-tone="light" aria-hidden="true" />
          <div className={styles.container}>
            <header className={`${styles.sectionHeader} ${styles.rise}`}>
              <h2 className={styles.sectionTitle}>How it works</h2>
              <p className={styles.lead}>Swap, earn, own. Only the first step is yours; the rest happens onchain.</p>
            </header>
            <ol className={styles.points}>
              {STEPS.map((step, index) => (
                <li key={step.title} className={`${styles.point} ${styles.rise}`} style={at(index + 1)}>
                  <span className={styles.pointNumber}>0{index + 1}</span>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                  <code className={styles.prompt}>{step.prompt}</code>
                </li>
              ))}
            </ol>
            <div className={`${styles.sectionActions} ${styles.rise}`} style={at(4)}>
              <Button href={appUrl()} icon>
                Start swapping
              </Button>
            </div>
          </div>
        </Reveal>

        {/* ---------- More than a swap: the other live features, on white ---------- */}
        <Reveal as="section" className={styles.sectionWhite} data-tone="light" id="features">
          <div className={styles.container}>
            <header className={`${styles.sectionHeader} ${styles.rise}`}>
              <h2 className={styles.sectionTitle}>More than a swap</h2>
              <p className={styles.lead}>The same app sends stock to friends, checks a token before you buy it and works with your AI agent.</p>
            </header>
            <div className={styles.moreGrid}>
              {MORE.map((feature, index) => (
                <article key={feature.title} className={`${styles.tile} ${styles.rise}`} style={at(index + 1)}>
                  <div className={styles.tileCopy}>
                    <h3>{feature.title}</h3>
                    <p>{feature.text}</p>
                  </div>
                  <div className={styles.moreFoot}>
                    <dl className={styles.checks}>
                      {feature.facts.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <a className={styles.moreLink} href={feature.href}>
                      {feature.cta} <ArrowRight aria-hidden="true" size={15} strokeWidth={1.75} />
                    </a>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </Reveal>

        {/* ---------- Stocks on black ---------- */}
        <Reveal as="section" className={`${styles.sectionBlack} ${styles.sunrise}`} id="stocks">
          <div className={styles.container}>
            <div className={`${styles.sectionHeaderRow} ${styles.rise}`}>
              <header className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>What you get back</h2>
                <p className={styles.lead}>Stock tokens issued by Robinhood, priced live onchain. Pick the one you want to own.</p>
              </header>
              <Button href={appUrl("/bag")} tone="glass" icon>
                Open your stock bag
              </Button>
            </div>
            <div className={styles.rise} style={at(1)}>
              <StockBack />
            </div>
          </div>
        </Reveal>

        {/* ---------- FAQ on white ---------- */}
        <Reveal as="section" className={styles.sectionWhite} data-tone="light" id="faq">
          <div className={`${styles.container} ${styles.faq}`}>
            <h2 className={`${styles.sectionTitle} ${styles.rise}`}>Questions about getting paid back</h2>
            <div className={`${styles.faqList} ${styles.rise}`} style={at(1)}>
              {FAQS.map((item) => (
                <details key={item.q} className={styles.faqItem}>
                  <summary>
                    {item.q}
                    <svg className={styles.chevron} viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4.5 6.5 8 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </Reveal>

        {/* ---------- Closing, on black above the dusk footer ---------- */}
        <Reveal as="section" className={styles.closing}>
          <div className={styles.skyTone} data-tone="light" aria-hidden="true" />
          <div className={styles.container}>
            <h2 className={`${styles.closingTitle} ${styles.rise}`}>
              Trade memes.
              <br />
              Keep the stocks.
            </h2>
            <div className={`${styles.closingActions} ${styles.rise}`} style={at(1)}>
              <Button href={appUrl()} icon>
                Go to app
              </Button>
              <Button href={appUrl("/activity")} tone="glass">
                See live paybacks
              </Button>
            </div>
          </div>
        </Reveal>
      </main>
    </SiteShell>
  );
}
