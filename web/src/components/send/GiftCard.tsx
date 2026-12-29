import styles from "./Send.module.css";

/** The gift card: Veul's sky gradient with who sent what. Shared by the claim page and (S1.3) the send preview. */
export function GiftCard({
  fromName,
  symbol,
  name,
  imageUrl,
  units,
  usd,
  footnote,
}: {
  fromName: string | null;
  symbol: string;
  name: string;
  imageUrl: string | null;
  units: number;
  usd: number | null;
  footnote?: string;
}) {
  const unitsText = units.toLocaleString("en-US", { maximumFractionDigits: 5 });
  return (
    <article className={styles.card} aria-label={`Stock gift: ${unitsText} ${symbol}`}>
      <div className={styles.cardTop}>
        <span className={styles.cardBrand}>
          <svg viewBox="130 264 741 500" aria-hidden="true" focusable="false">
            <path d="M376.5 264L510 514H737L603 764H357L473.5 546.5H281.5L130.5 264H376.5ZM870.5 264L803.5 389H557.5L624.5 264H870.5Z" />
          </svg>
          Veul
        </span>
        <span>Stock gift</span>
      </div>
      <div className={styles.cardMid}>
        <div className={styles.cardFrom}>{fromName ?? "Someone"} sent you</div>
        <div className={styles.cardValue}>
          {usd !== null ? `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} of ${symbol}` : `${unitsText} ${symbol}`}
        </div>
      </div>
      <div className={styles.cardBottom}>
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- small self-hosted logo
          <img src={imageUrl} alt="" width={26} height={26} />
        ) : (
          <span className={styles.cardLogoFallback} aria-hidden="true">
            {symbol.slice(0, 1)}
          </span>
        )}
        <span>
          {unitsText} {symbol}
          {name ? ` · ${name}` : ""}
        </span>
        {footnote ? <span className={styles.cardFoot}>{footnote}</span> : null}
      </div>
    </article>
  );
}
