import { ImageResponse } from "next/og";
import { readStoredLink } from "@/lib/server/send";

/**
 * The preview card WhatsApp, Telegram and X show for a gift link: the same sky card as the page, at 1200 x 630.
 * It uses only what the page itself shows (name, amount, stock); the claim key is in the fragment and never
 * reaches this route. Text only, no remote images, so a slow logo host can never break the preview.
 */

export const alt = "A stock gift on Veul";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const LOGO = "M376.5 264L510 514H737L603 764H357L473.5 546.5H281.5L130.5 264H376.5ZM870.5 264L803.5 389H557.5L624.5 264H870.5Z";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Stored state only: crawlers fetch this often, and it must not cost chain reads.
  const link = await readStoredLink(id).catch(() => null);
  const units = link ? Number(link.amount) / 10 ** link.decimals : 0;
  const usd = link?.priceUsd ? units * link.priceUsd : null;
  const value = !link
    ? "A stock gift"
    : usd !== null
      ? `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} of ${link.symbol}`
      : `${units.toLocaleString("en-US", { maximumFractionDigits: 5 })} ${link.symbol}`;
  const from = link ? `${link.fromName ?? "Someone"} sent you` : "Veul";
  const footer = !link
    ? "Send stock with a link"
    : link.status === "claimed"
      ? "Claimed"
      : link.status === "open" || link.status === "claiming"
        ? "Claim with email or Google. No wallet needed."
        : "This link is closed";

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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 30 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <svg width="54" height="36" viewBox="130 264 741 500" fill="#ffffff">
              <path d={LOGO} />
            </svg>
            Veul
          </div>
          <div style={{ display: "flex", opacity: 0.8 }}>Stock gift</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", fontSize: 40, opacity: 0.9 }}>{from}</div>
          <div style={{ display: "flex", fontSize: 112, letterSpacing: "-0.04em", lineHeight: 1 }}>{value}</div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 28 }}>
          <div style={{ display: "flex", opacity: 0.9 }}>
            {link ? `${units.toLocaleString("en-US", { maximumFractionDigits: 5 })} ${link.symbol}${link.name ? ` · ${link.name}` : ""}` : "veul.trade"}
          </div>
          <div
            style={{
              display: "flex",
              padding: "14px 26px",
              borderRadius: 999,
              background: "rgba(2, 16, 32, 0.55)",
              border: "1px solid rgba(255, 255, 255, 0.35)",
            }}
          >
            {footer}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
