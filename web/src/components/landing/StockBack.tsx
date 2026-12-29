"use client";

import { useEffect, useState } from "react";
import styles from "./StockBack.module.css";

/**
 * "What you get back": the four launch stocks as plain cards with real numbers. Each shows the live price from its
 * Uniswap pool on Robinhood Chain (/api/market, the same feed the app uses) and how much of that stock a $1,000
 * trade sends back at 0.25%. No sample swaps: when the feed is down the price row says so instead of inventing one.
 */

const PAYBACK_RATE = 0.0025;
const EXAMPLE_TRADE_USD = 1000;

const STOCKS = [
  { ticker: "NVDA", name: "NVIDIA", note: "The chips behind most AI models" },
  { ticker: "SPY", name: "S&P 500 ETF", note: "Five hundred US companies in one" },
  { ticker: "TSLA", name: "Tesla", note: "Cars, batteries and robots" },
  { ticker: "GOOGL", name: "Alphabet", note: "Search, YouTube and Gemini" },
];

type Quote = { priceUsd: number; change24h: number | null };
type MarketStock = { symbol: string; priceUsd?: number | null; change24h?: number | null };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function sharesBack(price: number) {
  const shares = (EXAMPLE_TRADE_USD * PAYBACK_RATE) / price;
  return shares.toFixed(shares < 0.01 ? 5 : 4);
}

export function StockBack() {
  const [quotes, setQuotes] = useState<Record<string, Quote> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/market", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((market: { stocks?: MarketStock[] }) => {
        const next: Record<string, Quote> = {};
        for (const stock of market.stocks ?? []) {
          if (stock.priceUsd && stock.priceUsd > 0) next[stock.symbol] = { priceUsd: stock.priceUsd, change24h: stock.change24h ?? null };
        }
        setQuotes(next);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailed(true);
        if (process.env.NODE_ENV !== "production") console.warn("StockBack: market feed failed", error);
      });
    return () => controller.abort();
  }, []);

  return (
    <div className={styles.wrap}>
      <ul className={styles.grid}>
        {STOCKS.map((stock) => {
          const quote = quotes?.[stock.ticker];
          const change = quote?.change24h;
          return (
            <li key={stock.ticker} className={styles.card}>
              <div className={styles.head}>
                {/* eslint-disable-next-line @next/next/no-img-element -- small static logos from /public */}
                <img className={styles.logo} src={`/stocks/${stock.ticker}.png`} alt="" width={40} height={40} />
                <div>
                  <p className={styles.ticker}>{stock.ticker}</p>
                  <p className={styles.name}>{stock.name}</p>
                </div>
              </div>

              <p className={styles.note}>{stock.note}</p>

              <div className={styles.price} aria-live="polite">
                {quote ? (
                  <>
                    <span className={styles.priceValue}>{usd.format(quote.priceUsd)}</span>
                    {change !== null && change !== undefined && (
                      <span className={change >= 0 ? styles.up : styles.down}>
                        {change >= 0 ? "+" : ""}
                        {change.toFixed(2)}% today
                      </span>
                    )}
                  </>
                ) : (
                  <span className={styles.pending}>{failed ? "Price unavailable right now" : "Loading price"}</span>
                )}
              </div>

              <div className={styles.back}>
                <span className={styles.backLabel}>A $1,000 trade sends back</span>
                <span className={styles.backValue}>{quote ? `${sharesBack(quote.priceUsd)} ${stock.ticker}` : `$2.50 in ${stock.ticker}`}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className={styles.source}>Live prices from the Uniswap pools on Robinhood Chain. Paybacks are 0.25% of each trade, claimed daily.</p>
    </div>
  );
}
