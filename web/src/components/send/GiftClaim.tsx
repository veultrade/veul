"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AuthProvider, useAuth } from "@/components/app/AuthProvider";
import { robinhoodChain } from "@/lib/chain";
import { claimTypedData, decodeClaimKey } from "@/lib/send/core";
import type { LinkStatus, PublicLink } from "@/lib/server/send";
import { explorerTx } from "@/lib/swap/client";
import { appUrl } from "@/lib/urls";
import { GiftCard } from "./GiftCard";
import styles from "./Send.module.css";

/**
 * The claim page. The claim key comes from the URL fragment and never leaves this browser: it signs "send this gift to
 * <my wallet>" here, and only that signature goes to Veul's relayer, which submits the claim and pays the gas.
 * The person claiming is never asked to approve tokens or sign a transaction.
 *
 * The key is moved out of the address bar as soon as the page runs (into sessionStorage for this tab), because sign-in
 * sends the current URL to the login provider (Google sign-in passes it as the return address) and wallets' deep links
 * pass it on too. With the fragment gone, only the bare /g/<id> leaves the browser.
 */
export function GiftClaim({ initial, blocked }: { initial: PublicLink | null; blocked: boolean }) {
  return (
    <AuthProvider>
      <Claim initial={initial} blocked={blocked} />
    </AuthProvider>
  );
}

const subscribeHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};

const keySlot = (id: string) => `veul.gift.${id}`;
/** If sessionStorage is blocked, the key lives here for the page's lifetime (a Google sign-in redirect loses it). */
const memoryKeys = new Map<string, string>();

/**
 * The link's key for this tab: takes a fresh fragment from the address bar (and strips it), else what was stashed.
 * "" means there is none. Idempotent, so it is safe as a useSyncExternalStore snapshot.
 */
function takeKey(id: string): string {
  const fragment = window.location.hash.replace(/^#/, "");
  if (fragment) {
    memoryKeys.set(id, fragment);
    try {
      sessionStorage.setItem(keySlot(id), fragment);
    } catch {}
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    return fragment;
  }
  try {
    return sessionStorage.getItem(keySlot(id)) ?? memoryKeys.get(id) ?? "";
  } catch {
    return memoryKeys.get(id) ?? "";
  }
}

function forgetKey(id: string) {
  memoryKeys.delete(id);
  try {
    sessionStorage.removeItem(keySlot(id));
  } catch {}
}

type Phase = "idle" | "signing" | "sending";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const CLOSED = new Set<string>(["expired", "cancelled", "short", "unapproved", "paused", "claiming"]);

function Claim({ initial, blocked }: { initial: PublicLink | null; blocked: boolean }) {
  const auth = useAuth();
  const [link, setLink] = useState(initial);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const linkId = initial?.id ?? "";
  // null on the server and before hydration; the key ("" if none) once the browser has it.
  const hash = useSyncExternalStore(subscribeHash, () => (linkId ? takeKey(linkId) : ""), () => null);
  const keyAccount = useMemo(() => {
    const key = hash ? decodeClaimKey(hash) : null;
    return key ? privateKeyToAccount(key) : null;
  }, [hash]);

  // A claimed gift shows "It's yours" only to its recipient: the server says who that is only when asked by them.
  const viewer = auth.address?.toLowerCase() ?? null;
  const [mine, setMine] = useState<{ viewer: string; link: PublicLink } | null>(null);
  useEffect(() => {
    if (!viewer || link?.status !== "claimed" || link.recipient) return;
    let alive = true;
    fetch(`/api/send/links/${link.id}?viewer=${viewer}`)
      .then((response) => (response.ok ? (response.json() as Promise<PublicLink>) : null))
      .then((data) => alive && data?.recipient && setMine({ viewer, link: data }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [viewer, link]);
  const shown = mine && mine.viewer === viewer ? mine.link : link;

  if (!link) return <Problem title="This link doesn't exist" text="Check that the whole link was copied, or ask the sender for a new one." />;

  const units = Number(link.amount) / 10 ** link.decimals;
  const usd = link.priceUsd ? units * link.priceUsd : null;
  const card = <GiftCard fromName={link.fromName} symbol={link.symbol} name={link.name} imageUrl={link.imageUrl} units={units} usd={usd} footnote={link.status === "claimed" ? "Claimed" : timeLeft(link.deadline)} />;
  const sender = link.fromName ?? "The sender";

  if (link.status === "claimed") return <Done link={shown ?? link} card={card} mine={Boolean(viewer && shown?.recipient === viewer)} />;
  if (blocked) return <Problem card={card} title="Not available where you are" text={`Stock tokens aren't offered in the United States and some other places. The gift stays with ${sender}.`} />;
  if (hash !== null && (!keyAccount || keyAccount.address.toLowerCase() !== link.claimKey.toLowerCase())) {
    return <Problem card={card} title="This link is incomplete" text="The part after the # is missing or changed. Open the exact link you were sent." />;
  }
  const closed = closedText(link.status, sender);
  if (closed) return <Problem card={card} title={closed.title} text={closed.text} />;

  async function claim() {
    if (!keyAccount || !auth.address || !link) return;
    setError(null);
    setPhase("signing");
    try {
      const recipient = getAddress(auth.address);
      const typed = claimTypedData({ sender: getAddress(link.sender), nonce: BigInt(link.nonce) }, recipient, getAddress(link.contract), robinhoodChain.id);
      const keySignature: Hex = await keyAccount.signTypedData(typed);
      setPhase("sending");
      let body: { ok?: boolean; tx?: string; error?: string; status?: string } = {};
      // "queued": another gift is going out this second (one relayer transaction at a time); wait and try again.
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await fetch("/api/send/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: link.id, recipient, keySignature }),
        });
        body = await response.json();
        if (body.status !== "queued") break;
        await sleep(2_500);
      }
      if (body.ok && body.tx) {
        forgetKey(link.id);
        setLink({ ...link, status: "claimed", recipient: recipient.toLowerCase(), claimTx: body.tx, claimedAt: Math.floor(Date.now() / 1000) });
        return;
      }
      setError(body.error ?? "The claim did not go through. Try again in a moment.");
      // A gift that changed state (claimed elsewhere, expired, sender moved the stock) switches to that screen.
      if (body.status && CLOSED.has(body.status)) setLink({ ...link, status: body.status as LinkStatus });
    } catch {
      setError("The claim did not go through. Try again in a moment.");
    } finally {
      setPhase("idle");
    }
  }

  return (
    <Screen>
      {card}
      {link.note ? (
        <div className={styles.note}>
          <div className={styles.noteFrom}>Note from {sender}</div>
          {link.note}
        </div>
      ) : null}

      {auth.authenticated && auth.address ? (
        <>
          <div className={styles.who}>
            <span className={styles.whoDot} aria-hidden="true">
              {(auth.label ?? "?").slice(0, 1).toUpperCase()}
            </span>
            <span className={styles.whoLabel}>{auth.label}</span>
            <span className={styles.mono}>
              {auth.address.slice(0, 6)}…{auth.address.slice(-4)}
            </span>
          </div>
          {phase !== "idle" ? (
            <ol className={styles.steps} aria-live="polite">
              <li className={phase === "signing" ? styles.stepActive : styles.stepDone}>Signing with the link&apos;s key</li>
              <li className={phase === "sending" ? styles.stepActive : undefined}>Sending (Veul pays the gas)</li>
              <li>Moving {link.symbol} to your wallet</li>
            </ol>
          ) : null}
        </>
      ) : null}

      <div className={styles.actions}>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {!auth.configured ? (
          <p className={styles.error}>Sign-in is not set up on this site yet.</p>
        ) : auth.authenticated && auth.address ? (
          <button className={styles.primary} onClick={claim} disabled={phase !== "idle" || !keyAccount}>
            {phase === "idle" ? `Claim ${units.toLocaleString("en-US", { maximumFractionDigits: 5 })} ${link.symbol}` : "Claiming…"}
          </button>
        ) : (
          <button className={styles.primary} onClick={auth.login} disabled={!auth.ready}>
            Claim with email or Google
          </button>
        )}
        <p className={styles.safe}>
          <b>No app, no gas.</b> {auth.authenticated ? `The stock goes straight from ${sender}'s wallet to yours.` : "Claiming only needs a sign-in."}
          <br />
          Veul never asks you to approve tokens.
        </p>
      </div>
    </Screen>
  );
}

function Done({ link, card, mine }: { link: PublicLink; card: React.ReactNode; mine: boolean }) {
  if (!mine) {
    return <Problem card={card} title="Already claimed" text="Each link works once, and this one has been used. If that wasn't you, let the sender know." />;
  }
  const units = Number(link.amount) / 10 ** link.decimals;
  return (
    <Screen>
      <div className={styles.success}>
        <div className={styles.ring} aria-hidden="true">
          <Check size={30} strokeWidth={2.25} />
        </div>
        <h1 className={styles.title}>It&apos;s yours</h1>
        <p className={styles.muted}>{link.fromName ? `${link.fromName}'s gift` : "Your gift"} landed in your wallet.</p>
        <div className={styles.holding}>
          {link.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- small self-hosted logo
            <img src={link.imageUrl} alt="" width={36} height={36} />
          ) : null}
          <div>
            <b>{link.symbol}</b>
            <div className={styles.small}>{link.name}</div>
          </div>
          <div className={styles.holdingRight}>
            <b>{units.toLocaleString("en-US", { maximumFractionDigits: 5 })}</b>
            {link.priceUsd ? <div className={styles.small}>${(units * link.priceUsd).toFixed(2)}</div> : null}
          </div>
        </div>
      </div>
      <div className={styles.actions}>
        <a className={styles.primary} href={appUrl("/bag")}>
          Open Veul
        </a>
        {link.claimTx ? (
          <p className={styles.safe}>
            <a href={explorerTx(link.claimTx)} target="_blank" rel="noreferrer">
              View on Blockscout
            </a>
          </p>
        ) : null}
      </div>
    </Screen>
  );
}

function closedText(status: LinkStatus, sender: string): { title: string; text: string } | null {
  switch (status) {
    case "expired":
      return { title: "This gift expired", text: `The stock stayed in ${sender}'s wallet, so nothing was lost. Ask for a new link.` };
    case "cancelled":
      return { title: "This gift is no longer available", text: `It was cancelled by ${sender} or already claimed.` };
    case "short":
      return { title: `${sender} no longer holds this stock`, text: `The link is fine, but the stock isn't in ${sender}'s wallet any more. Once it's topped up, the same link works again.` };
    case "unapproved":
      return { title: "This gift isn't ready yet", text: `${sender} still needs to finish setting up this stock for gifts. The same link works once that's done.` };
    case "paused":
      return { title: "Transfers are paused", text: "The token's issuer has paused transfers for now, for example during a stock split. Your link still works once they resume." };
    case "claiming":
      return { title: "Being claimed right now", text: "A claim for this link is going through. If it was yours, refresh in a minute to see it land." };
    default:
      return null;
  }
}

function timeLeft(deadline: number) {
  const seconds = deadline - Math.floor(Date.now() / 1000);
  if (seconds <= 0) return "Expired";
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d left`;
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)}h left`;
  return `${Math.max(1, Math.floor(seconds / 60))}m left`;
}

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Veul home">
          <svg viewBox="130 264 741 500" aria-hidden="true" focusable="false">
            <path d="M376.5 264L510 514H737L603 764H357L473.5 546.5H281.5L130.5 264H376.5ZM870.5 264L803.5 389H557.5L624.5 264H870.5Z" />
          </svg>
          Veul
        </Link>
      </header>
      <div className={styles.body}>{children}</div>
    </main>
  );
}

function Problem({ card, title, text }: { card?: React.ReactNode; title: string; text: string }) {
  return (
    <Screen>
      {card}
      <div className={styles.problem}>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.muted}>{text}</p>
      </div>
      <div className={styles.actions}>
        <Link className={styles.secondary} href="/">
          What is Veul?
        </Link>
      </div>
    </Screen>
  );
}
