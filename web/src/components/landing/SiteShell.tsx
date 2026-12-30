import type { ReactNode } from "react";
import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";
import { appUrl } from "@/lib/urls";
import { PlanetDots } from "./PlanetDots";
import { SiteHeader } from "./SiteHeader";
import styles from "./Landing.module.css";

/**
 * The public site's frame in the Elyx look (2026-12-23): tokens, the sticky header and the footer, which closes on
 * the "dusk" gradient (black into blue) with the planet dots. Used by the landing, the legal pages and the 404.
 * Links point at "/#…" so they work from any page.
 */

export const GITHUB_URL = "https://github.com/veultrade/veul";
export const CONTACT_EMAIL = "hello@veul.trade";
export const X_HANDLE = "@veultrade";
export const X_URL = "https://x.com/veultrade";

const FOOTER_COLUMNS = [
  { title: "Product", links: [{ href: appUrl(), label: "Markets" }, { href: appUrl("/bag"), label: "Stock bag" }, { href: appUrl("/activity"), label: "Activity" }, { href: appUrl("/send"), label: "Send stock" }] },
  { title: "Learn", links: [{ href: "/#how", label: "How it works" }, { href: "/docs", label: "Docs" }, { href: "/#estimate", label: "Estimate" }, { href: "/#faq", label: "FAQ" }, { href: "/docs#agents", label: "For agents" }] },
  { title: "Contact", links: [{ href: X_URL, label: `X ${X_HANDLE}` }, { href: GITHUB_URL, label: "GitHub" }, { href: `mailto:${CONTACT_EMAIL}`, label: CONTACT_EMAIL }] },
  { title: "Legal", links: [{ href: "/terms", label: "Terms of use" }, { href: "/privacy", label: "Privacy" }] },
];

function NextIcon() {
  return (
    <svg className={styles.buttonIcon} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Pill button, after elyx's: "chrome" is white with marine type for the one main action, "glass" is a blurred
 * dark pill for the rest. Large is 48px, small 36px. The chevron nudges right on hover.
 */
export function Button({
  href,
  children,
  tone = "chrome",
  size = "large",
  icon = false,
  id,
}: {
  href: string;
  children: ReactNode;
  tone?: "chrome" | "glass";
  size?: "large" | "small";
  icon?: boolean;
  id?: string;
}) {
  const classes = [styles.button, tone === "chrome" ? styles.buttonChrome : styles.buttonGlass, size === "small" ? styles.buttonSmall : styles.buttonLarge];
  return (
    <Link id={id} href={href} className={classes.join(" ")}>
      {children}
      {icon && <NextIcon />}
    </Link>
  );
}

function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerDusk} aria-hidden="true">
        <PlanetDots className={styles.footerDots} horizon={1.02} flip />
      </div>
      <div className={styles.container}>
        <div className={styles.footerTop}>
          <div className={styles.footerBrand}>
            <Wordmark name="Veul" href="/" />
            <p>
              Built on <strong>Robinhood Chain</strong>. Swaps through <strong>Uniswap</strong>.
            </p>
          </div>
          <nav className={styles.footerColumns} aria-label="Footer">
            {FOOTER_COLUMNS.map((column) => (
              <div key={column.title}>
                <h3>{column.title}</h3>
                <ul>
                  {column.links.map((link) => (
                    <li key={link.label}>
                      <Link href={link.href}>{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <p className={styles.footerNote}>
          Memecoins can lose all of their value. Stock tokens are issued by Robinhood, not by Veul, and follow their stocks up and down. Veul is not available to US
          persons. The swap and stock bag shown on this site are examples. Nothing here is financial advice.
        </p>
      </div>
    </footer>
  );
}

/** Wraps a public page in the site tokens, header and footer. */
export function SiteShell({ children, heroCta = false }: { children: ReactNode; heroCta?: boolean }) {
  return (
    <div className={styles.root}>
      <SiteHeader heroCta={heroCta} />
      {children}
      <Footer />
    </div>
  );
}
