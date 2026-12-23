import { Button, SiteShell } from "@/components/landing/SiteShell";

/** Branded 404 in the site's shared frame. */
export default function NotFound() {
  return (
    <SiteShell>
      <main style={{ minHeight: "70vh", display: "grid", placeItems: "center", textAlign: "center", padding: "160px 24px 96px" }}>
        <div style={{ display: "grid", justifyItems: "center", gap: 20 }}>
          <p style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--lav)", letterSpacing: "0.04em" }}>404</p>
          <h1 style={{ margin: 0, fontFamily: "var(--display)", fontStretch: "125%", fontWeight: 400, fontSize: "clamp(36px, 5vw, 60px)", lineHeight: 1.05, letterSpacing: "-0.02em", color: "var(--text)" }}>Nothing to swap here.</h1>
          <p style={{ margin: "0 0 12px", color: "var(--muted)" }}>This page does not exist. Check the link, or head back.</p>
          <Button href="/">Back to Veul</Button>
        </div>
      </main>
    </SiteShell>
  );
}
