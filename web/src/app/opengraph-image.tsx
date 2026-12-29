import { ImageResponse } from "next/og";

/**
 * The share card for veul.trade and every page under it (the app, terms, privacy); gift links have their own.
 * The landing's day sky, the wordmark and the promise. No data.
 *
 * Rendered per request: OpenNext on Workers has no incremental cache configured here (open-next.config.ts), so a
 * prerendered image route answers 404 in production. Gift images are dynamic already and work.
 */

export const dynamic = "force-dynamic";

export const alt = "Veul: Swap. Earn. Own. The swap app that pays you back in stocks.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LOGO = "M376.5 264L510 514H737L603 764H357L473.5 546.5H281.5L130.5 264H376.5ZM870.5 264L803.5 389H557.5L624.5 264H870.5Z";

export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          color: "#ffffff",
          backgroundImage: "linear-gradient(170deg, #021020 0%, #003666 34%, #008ed8 66%, #a1dff5 100%)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 36 }}>
          <svg width="60" height="40" viewBox="130 264 741 500" fill="#ffffff">
            <path d={LOGO} />
          </svg>
          Veul
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ display: "flex", fontSize: 104, letterSpacing: "-0.04em", lineHeight: 1 }}>Swap. Earn. Own.</div>
          <div style={{ display: "flex", fontSize: 30, opacity: 0.9, whiteSpace: "nowrap" }}>The swap app on Robinhood Chain that pays you back in stocks.</div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 28 }}>
          <div style={{ display: "flex", opacity: 0.9 }}>veul.trade</div>
          <div
            style={{
              display: "flex",
              padding: "14px 26px",
              borderRadius: 999,
              background: "rgba(2, 16, 32, 0.55)",
              border: "1px solid rgba(255, 255, 255, 0.35)",
            }}
          >
            Uniswap on Robinhood Chain
          </div>
        </div>
      </div>
    ),
    size,
  );
}
