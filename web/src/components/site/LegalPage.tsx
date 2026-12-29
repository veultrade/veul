import type { ReactNode } from "react";
import { SiteShell } from "@/components/landing/SiteShell";
import styles from "./LegalPage.module.css";

/** Reading layout for terms and privacy: one narrow column, quiet type, in the site's shared frame. */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <SiteShell>
      <main className={styles.page}>
        <h1>{title}</h1>
        <p className={styles.meta}>Last updated {updated}.</p>
        <div className={styles.body}>{children}</div>
      </main>
    </SiteShell>
  );
}
