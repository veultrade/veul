import styles from "./ProductShot.module.css";

/**
 * The hero's product picture, after elyx.design's app window: a light window frame, and inside it a sky with the
 * Veul app drawn as dark glass panels (Markets list, trade ticket). A "payback recorded" notice slides in on a
 * loop, the way a swap lands in the app. Built in HTML so it stays sharp; every figure is a sample, and the window
 * says so.
 */

const ROWS = [
  { ticker: "NVDA", name: "NVIDIA", price: "$181.42", change: "+2.14%", up: true },
  { ticker: "TSLA", name: "Tesla", price: "$412.08", change: "+0.86%", up: true },
  { ticker: "SPY", name: "S&P 500 ETF", price: "$668.31", change: "+0.41%", up: true },
  { ticker: "GOOGL", name: "Alphabet", price: "$247.90", change: "−0.32%", up: false },
  { ticker: "AAPL", name: "Apple", price: "$254.16", change: "+0.27%", up: true },
];

function Logo({ ticker, size = 18 }: { ticker: string; size?: number }) {
  return (
    <span className={styles.logo}>
      {/* eslint-disable-next-line @next/next/no-img-element -- tiny static logos from /public, no optimisation needed */}
      <img src={`/stocks/${ticker}.png`} alt="" width={size} height={size} />
    </span>
  );
}

export function ProductShot() {
  return (
    <div className={styles.window} role="img" aria-label="The Veul app, sample view: a list of stock tokens and a ticket buying NVDA with ETH">
      <div className={styles.toolbar} aria-hidden="true">
        <span className={styles.lights}>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.tabs}>
          <b>Markets</b>
          <span>Bag</span>
          <span>Activity</span>
        </span>
        <span className={styles.address}>app.veul.trade</span>
        <span className={styles.sample}>Sample view</span>
      </div>

      <div className={styles.sky} aria-hidden="true">
        <div className={styles.stage}>
          <div className={styles.markets}>
            <div className={styles.marketsHead}>
              <span>Stocks</span>
              <span className={styles.filters}>
                <b>All</b>
                <span>Gainers</span>
                <span>New</span>
              </span>
            </div>
            <ul className={styles.list}>
              {ROWS.map((row, index) => (
                <li key={row.ticker} className={`${styles.row} ${index === 0 ? styles.rowActive : ""}`}>
                  <Logo ticker={row.ticker} />
                  <span className={styles.name}>
                    <b>{row.ticker}</b>
                    <small>{row.name}</small>
                  </span>
                  <span className={styles.price}>{row.price}</span>
                  <span className={row.up ? styles.up : styles.down}>{row.change}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className={styles.ticket}>
            <p className={styles.ticketTitle}>
              <Logo ticker="NVDA" size={16} />
              Buy NVDA
            </p>
            <div className={styles.field}>
              <small>You pay</small>
              <span>
                <b>0.25</b>
                <em>ETH</em>
              </span>
            </div>
            <div className={styles.field}>
              <small>At least</small>
              <span>
                <b>4.871</b>
                <em>NVDA</em>
              </span>
            </div>
            <div className={styles.back}>
              <span>Back to you</span>
              <b>$2.23 in NVDA</b>
            </div>
            <span className={styles.cta}>
              <span className={styles.ctaLabel}>Swap</span>
            </span>
          </div>

          {/* Looping notice: the swap above lands and its payback is recorded. */}
          <div className={styles.notice}>
            <span className={styles.noticeIcon}>
              <svg viewBox="0 0 16 16">
                <path d="m4 8.5 2.5 2.5L12 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className={styles.noticeText}>
              <b>Payback recorded</b>
              <small>+$2.23 in NVDA · claim from tomorrow</small>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
