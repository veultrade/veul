"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Wordmark } from "@/components/site/Wordmark";
import { appUrl } from "@/lib/urls";
import styles from "./Landing.module.css";

/**
 * Sticky header, after elyx.design: no veil at the top, a blurred veil fades in over the first 64px of scroll
 * (CSS scroll timeline). Over light sections ([data-tone="light"]) it switches to dark type. The "Go to app"
 * pill stays hidden while the hero's own button is on screen, and blurs in once it scrolls away; on pages without
 * a hero button it is always shown.
 */
export function SiteHeader({ heroCta = false }: { heroCta?: boolean }) {
  // Pages with a hero button start with the header button hidden, so it does not flash on load.
  const [ctaShown, setCtaShown] = useState(!heroCta);
  const [tone, setTone] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const heroButton = document.getElementById("hero-cta");
    if (!heroButton) return;
    const observer = new IntersectionObserver(([entry]) => setCtaShown(!entry.isIntersecting), { rootMargin: "-64px 0px 0px 0px" });
    observer.observe(heroButton);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const light = [...document.querySelectorAll<HTMLElement>('[data-tone="light"]')];
    if (!light.length) return;
    const under = new Set<Element>();
    // A thin strip where the header sits: a section "is under the header" while it crosses that strip.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) under.add(entry.target);
          else under.delete(entry.target);
        }
        setTone(under.size ? "light" : "dark");
      },
      { rootMargin: "0px 0px -94% 0px" },
    );
    light.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  return (
    <header className={styles.header} data-tone={tone} data-cta={ctaShown ? "shown" : "hidden"}>
      <div className={styles.headerStart}>
        <Wordmark name="Veul" href="/" />
        <nav className={styles.nav} aria-label="Main">
          <Link href="/#how">How it works</Link>
          <Link href="/#features">Features</Link>
          <Link href="/#stocks">Stocks</Link>
          <Link href="/docs">Docs</Link>
          <Link href="/#faq">FAQ</Link>
        </nav>
      </div>
      <div className={styles.headerActions}>
        <Link href={appUrl("/activity")} className={`${styles.button} ${styles.buttonGlass} ${styles.buttonSmall} ${styles.headerGlass}`}>
          <span className={styles.liveDot} aria-hidden="true" />
          Live paybacks
        </Link>
        <Link href={appUrl()} className={`${styles.button} ${styles.buttonChrome} ${styles.buttonSmall} ${styles.headerCta}`} tabIndex={ctaShown ? undefined : -1}>
          Go to app
        </Link>
      </div>
    </header>
  );
}
