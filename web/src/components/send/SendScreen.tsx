"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPublicClient, defineChain, getAddress, http, parseAbi, parseUnits, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useAuth } from "@/components/app/AuthProvider";
import { CopyButton } from "@/components/app/CopyButton";
import { TokenAvatar } from "@/components/app/TokenAvatar";
import { robinhoodChain } from "@/lib/chain";
import { getJson, type BalancesResponse } from "@/lib/market";
import { DEFAULT_LINK_DAYS, LIST_SIGNATURE_SECONDS, NAME_MAX, NOTE_MAX, PERMIT2, cardTextProblem, cleanText, encodeClaimKey, listMessage, permitTypedData, randomNonce, type Gift } from "@/lib/send/core";
import type { PublicLink, SendSetup } from "@/lib/server/send";
import { explorerTx } from "@/lib/swap/client";
import { SITE_URL } from "@/lib/urls";
import { GiftCard } from "./GiftCard";
import screens from "@/components/app/Screens.module.css";
import styles from "./SendScreen.module.css";

/**
 * Send: pick a stock you hold, an amount in dollars and a note, sign once, share the link. And "My links".
 * Signing happens in the wallet; the claim key is made here and only its public address goes to the server.
 */

const ERC20 = parseAbi(["function allowance(address owner, address spender) view returns (uint256)", "function approve(address spender, uint256 amount) returns (bool)"]);
const PERMIT2_ABI = parseAbi(["function invalidateUnorderedNonces(uint256 wordPos, uint256 mask)"]);
const MAX = 2n ** 256n - 1n;
const DAYS = [1, 7, 30] as const;
const KEYS_STORAGE = "veul.send.keys"; // link id -> fragment, so "Copy link" works later on this device (removed once the link closes)
const LIST_STORAGE = "veul.send.list-signature";

type Stock = SendSetup["stocks"][number];
type Step = "idle" | "approving" | "signing" | "saving";
type Ready = { id: string; url: string; stock: Stock; units: number; usd: number; fromName: string | null; days: number };

function publicClient() {
  const chain = defineChain({ ...robinhoodChain, rpcUrls: { default: { http: [`${window.location.origin}/api/rpc`] } } });
  return createPublicClient({ chain, transport: http() });
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be blocked (private mode); links still work, only "Copy link" later needs it.
  }
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const units = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 5 });

export function SendScreen() {
  const [tab, setTab] = useState<"send" | "links">("send");
  return (
    <div className={screens.page}>
      <header className={screens.title}>
        <h1>Send</h1>
        <p>Send stock with a link. They sign in with email or Google and it moves from your wallet to theirs. No gas for either of you.</p>
      </header>
      <div className={styles.tabs} role="tablist" aria-label="Send">
        <button role="tab" aria-selected={tab === "send"} onClick={() => setTab("send")}>
          New link
        </button>
        <button role="tab" aria-selected={tab === "links"} onClick={() => setTab("links")}>
          My links
        </button>
      </div>
      {tab === "send" ? <SendForm /> : <MyLinks />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------
// New link
// ------------------------------------------------------------------------------------------------------------------

function SendForm() {
  const auth = useAuth();
  const [setup, setSetup] = useState<SendSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [balances, setBalances] = useState<{ address: string; data: BalancesResponse } | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [usd, setUsd] = useState("20");
  const [note, setNote] = useState("");
  const [fromName, setFromName] = useState("");
  const [days, setDays] = useState<number>(DEFAULT_LINK_DAYS);
  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);

  useEffect(() => {
    let alive = true;
    getJson<SendSetup>("/api/send/setup")
      .then((data) => alive && setSetup(data))
      .catch((reason: Error) => alive && setSetupError(reason.message));
    return () => {
      alive = false;
    };
  }, []);

  const loadBalances = useCallback(() => {
    if (!auth.address) return;
    const address = auth.address;
    getJson<BalancesResponse>(`/api/balances?address=${address}`)
      .then((data) => setBalances({ address, data }))
      .catch(() => {});
  }, [auth.address]);
  useEffect(loadBalances, [loadBalances]);

  // Wallets with contract code (smart wallets, EIP-7702 accounts) sign through EIP-1271, which the server refuses
  // for now: say so before they sign instead of after.
  const [hasCode, setHasCode] = useState<{ address: string; code: boolean } | null>(null);
  useEffect(() => {
    if (!auth.address) return;
    const address = auth.address;
    let alive = true;
    publicClient()
      .getCode({ address: getAddress(address) })
      .then((code) => alive && setHasCode({ address, code: Boolean(code && code !== "0x") }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [auth.address]);
  const smartWallet = hasCode?.address === auth.address && hasCode.code;

  // Stocks this wallet holds, most valuable first.
  const held = useMemo(() => {
    if (!setup || !balances || balances.address !== auth.address) return [];
    return setup.stocks
      .map((stock) => {
        const row = balances.data.tokens.find((t) => t.address.toLowerCase() === stock.address.toLowerCase());
        return { stock, amount: row ? Number(row.amount) : 0 };
      })
      .filter((h) => h.amount > 0)
      .sort((a, b) => b.amount * b.stock.priceUsd - a.amount * a.stock.priceUsd);
  }, [setup, balances, auth.address]);

  const chosen = held.find((h) => h.stock.address === pick) ?? held[0] ?? null;
  const stock = chosen?.stock ?? null;
  const dollars = Math.max(0, Number(usd.replace(",", ".")) || 0);
  const giftUnits = stock ? dollars / stock.priceUsd : 0;
  const feeUnits = stock && setup && setup.feeBps > 0 ? Math.max((giftUnits * setup.feeBps) / 10_000, setup.minFeeUsd / stock.priceUsd) : 0;
  const tooMuch = chosen ? giftUnits + feeUnits > chosen.amount : false;
  const tooSmall = setup ? dollars < setup.minGiftUsd : false;
  const textProblem = cardTextProblem(cleanText(fromName, NAME_MAX), cleanText(note, NOTE_MAX));

  if (!auth.configured) return <p className={styles.notice}>Sign-in is not set up on this site yet.</p>;
  if (!auth.authenticated || !auth.address) {
    return (
      <div className={styles.empty}>
        <p>Log in to send stock you hold.</p>
        <button className="btn btn-main" onClick={auth.login}>
          Log in
        </button>
      </div>
    );
  }
  if (setupError) return <p className={styles.notice}>{setupError}</p>;
  if (!setup) return <p className={styles.notice}>Loading…</p>;
  if (!setup.live) return <p className={styles.notice}>Veul Send is not live yet. Links open soon.</p>;
  if (ready) return <LinkReady ready={ready} onAnother={() => { setReady(null); loadBalances(); }} />;
  if (smartWallet) {
    return (
      <p className={styles.notice}>
        This wallet is a smart wallet (it has contract code), and Veul Send only works with plain wallets for now. Send from a regular wallet.
      </p>
    );
  }
  if (balances && held.length === 0) {
    return <p className={styles.notice}>You don&apos;t hold any listed stock yet. Buy some on Markets, then send it here.</p>;
  }
  if (!stock || !chosen) return <p className={styles.notice}>Loading your stocks…</p>;

  async function create() {
    if (!stock || !setup?.contract || !auth.address) return;
    setError(null);
    try {
      const sender = getAddress(auth.address);
      const token = getAddress(stock.address);
      const contract = getAddress(setup.contract);
      // Whole base units, rounded down, so the gift never asks for more than the wallet holds.
      const amount = parseUnits(giftUnits.toFixed(Math.min(stock.decimals, 9)), stock.decimals);
      const fee = feeUnits > 0 ? parseUnits(feeUnits.toFixed(Math.min(stock.decimals, 9)), stock.decimals) : 0n;
      const wallet = await auth.walletClient();
      const client = publicClient();

      // One-time per stock: let Permit2 move it (Uniswap sellers usually did this already).
      const allowance = await client.readContract({ address: token, abi: ERC20, functionName: "allowance", args: [sender, PERMIT2] });
      if (allowance < amount + fee) {
        setStep("approving");
        const hash = await wallet.writeContract({ account: sender, chain: wallet.chain, address: token, abi: ERC20, functionName: "approve", args: [PERMIT2, MAX] });
        const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status !== "success") throw new Error("The approval failed onchain.");
      }

      setStep("signing");
      const claimKey = generatePrivateKey();
      const gift: Gift = {
        sender,
        token,
        amount,
        fee,
        nonce: randomNonce(),
        deadline: BigInt(Math.floor(Date.now() / 1000) + days * 86_400),
        claimKey: privateKeyToAccount(claimKey).address,
      };
      const senderSignature = await wallet.signTypedData({ account: sender, ...permitTypedData(gift, contract, robinhoodChain.id) });

      setStep("saving");
      const response = await fetch("/api/send/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender,
          token,
          amount: amount.toString(),
          fee: fee.toString(),
          nonce: gift.nonce.toString(),
          deadline: Number(gift.deadline),
          claimKey: gift.claimKey,
          senderSignature,
          fromName: cleanText(fromName, NAME_MAX) || undefined,
          note: cleanText(note, NOTE_MAX) || undefined,
        }),
      });
      const body = (await response.json()) as { id?: string; error?: string };
      if (!response.ok || !body.id) throw new Error(body.error ?? "The link could not be saved.");
      const fragment = encodeClaimKey(claimKey);
      writeJson(KEYS_STORAGE, { ...(readJson<Record<string, string>>(KEYS_STORAGE) ?? {}), [body.id]: fragment });
      setReady({ id: body.id, url: `${SITE_URL}/g/${body.id}#${fragment}`, stock, units: giftUnits, usd: dollars, fromName: fromName.trim() || null, days });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Something went wrong.";
      // Wallets phrase a refusal in many ways; keep the screen calm about it.
      setError(/reject|denied|cancel/i.test(message) ? "You cancelled in your wallet. Nothing was sent." : message.slice(0, 200));
    } finally {
      setStep("idle");
    }
  }

  const busy = step !== "idle";
  const label = { idle: "Sign and create link", approving: `Allowing ${stock.symbol} for gifts…`, signing: "Sign in your wallet…", saving: "Saving the link…" }[step];

  return (
    <div className={styles.grid}>
      <form
        className={styles.panel}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <fieldset className={styles.field} disabled={busy}>
          <legend className={styles.label}>
            <span>Stock</span>
            <span>
              You hold {units(chosen.amount)} {stock.symbol} ({money(chosen.amount * stock.priceUsd)})
            </span>
          </legend>
          <div className={styles.stocks}>
            {held.map(({ stock: s }) => (
              <button type="button" key={s.address} className={styles.stock} aria-pressed={s.address === stock.address} onClick={() => setPick(s.address)}>
                <TokenAvatar token={{ symbol: s.symbol, kind: "stock", imageUrl: s.imageUrl }} size={22} />
                {s.symbol}
              </button>
            ))}
          </div>
        </fieldset>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="send-amount">
            <span>Amount</span>
            <span>
              ≈ {units(giftUnits)} {stock.symbol}
            </span>
          </label>
          <div className={styles.amount}>
            <span aria-hidden="true">$</span>
            <input id="send-amount" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} disabled={busy} autoComplete="off" />
          </div>
          <div className={styles.presets}>
            {[5, 20, 50, 100].map((v) => (
              <button type="button" key={v} onClick={() => setUsd(String(v))} disabled={busy}>
                ${v}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="send-note">
            <span>Note</span>
            <span>
              {note.length} / {NOTE_MAX}
            </span>
          </label>
          <textarea id="send-note" rows={2} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Happy birthday. Hold it for a while." disabled={busy} />
        </div>

        <div className={styles.row2}>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="send-name">
              <span>Your name on the card</span>
            </label>
            <input id="send-name" className={styles.input} maxLength={NAME_MAX} value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Someone" disabled={busy} />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="send-days">
              <span>Link expires</span>
            </label>
            <select id="send-days" className={styles.input} value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={busy}>
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d === 1 ? "1 day" : `${d} days`}
                </option>
              ))}
            </select>
          </div>
        </div>

        <dl className={styles.summary}>
          <div>
            <dt>They get</dt>
            <dd>
              {money(dollars)} · {units(giftUnits)} {stock.symbol}
            </dd>
          </div>
          <div>
            <dt>Veul fee</dt>
            <dd>{feeUnits > 0 ? `${money(feeUnits * stock.priceUsd)} in ${stock.symbol}` : <span className={styles.free}>Free during launch</span>}</dd>
          </div>
          <div>
            <dt>Gas</dt>
            <dd className={styles.free}>Free, Veul pays it</dd>
          </div>
          <div>
            <dt>If nobody claims it</dt>
            <dd>Stays in your wallet</dd>
          </div>
        </dl>

        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className={`btn btn-main ${styles.submit}`} disabled={busy || tooMuch || tooSmall || Boolean(textProblem)}>
          {tooMuch ? `You hold less ${stock.symbol} than that` : tooSmall ? `At least ${money(setup.minGiftUsd)}` : textProblem ?? label}
        </button>
        <p className={styles.fine}>One signature, no transaction (a first gift of a stock also asks once to allow it). The stock stays in your wallet until someone claims it.</p>
      </form>

      <aside className={styles.preview} aria-label="What they see">
        <div className={styles.previewLabel}>What they see</div>
        <GiftCard fromName={fromName.trim() || null} symbol={stock.symbol} name={stock.name} imageUrl={stock.imageUrl} units={giftUnits} usd={dollars} footnote={`${days}d left`} />
        {note.trim() ? <div className={styles.bubble}>{note.trim()}</div> : null}
      </aside>
    </div>
  );
}

/** The link as a QR code, drawn in the browser (the key is in it, so it is never sent anywhere to be drawn). */
function LinkQr({ url }: { url: string }) {
  const [qr, setQr] = useState<{ url: string; src: string } | null>(null);
  useEffect(() => {
    let alive = true;
    // Loaded on demand in the browser only: the server render never needs it (its Node build reaches for fs).
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 1, width: 360, color: { dark: "#021020", light: "#ffffff" } }))
      .then((src) => alive && setQr({ url, src }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url]);
  if (!qr || qr.url !== url) return <div className={styles.qr} aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element -- a data URL made on this page
  return <img className={styles.qr} src={qr.src} alt="QR code of the gift link" width={180} height={180} />;
}

function LinkReady({ ready, onAnother }: { ready: Ready; onAnother: () => void }) {
  const text = `${ready.fromName ? `${ready.fromName} sent you` : "You got"} ${money(ready.usd)} of ${ready.stock.symbol} on Veul`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const [showQr, setShowQr] = useState(false);
  return (
    <div className={styles.grid}>
      <div className={styles.panel}>
        <p className={styles.ok}>Link ready</p>
        <div className={styles.linkBox}>
          <code>{ready.url}</code>
          <CopyButton value={ready.url} label="Copy" />
        </div>
        {/*
          Only copy and the phone's own share sheet: "share to WhatsApp / Telegram / X" buttons put the whole link,
          key included, in those companies' web addresses, and a public post lets the first stranger claim it.
        */}
        <div className={styles.share}>
          {canShare ? (
            <button type="button" onClick={() => navigator.share({ title: "A stock gift", text, url: ready.url }).catch(() => {})}>
              Share…
            </button>
          ) : null}
          <button type="button" aria-expanded={showQr} onClick={() => setShowQr((open) => !open)}>
            {showQr ? "Hide QR code" : "Show QR code"}
          </button>
        </div>
        {/* Hidden until asked for: a QR on screen can be photographed by anyone nearby, and it claims the gift. */}
        {showQr ? (
          <div className={styles.qrBox}>
            <LinkQr url={ready.url} />
            <p className={styles.fine}>For handing a gift over in person: they scan it with their phone camera. Anyone who scans it can claim it.</p>
          </div>
        ) : null}
        <p className={styles.fine}>
          Whoever has this link can claim it, once. Send it in a private chat to the person it is for, never in a public post. You can cancel it in My links until it is claimed.
        </p>
        <button type="button" className={`btn btn-quiet ${styles.submit}`} onClick={onAnother}>
          Send another
        </button>
      </div>
      <aside className={styles.preview}>
        <div className={styles.previewLabel}>What they see</div>
        <GiftCard fromName={ready.fromName} symbol={ready.stock.symbol} name={ready.stock.name} imageUrl={ready.stock.imageUrl} units={ready.units} usd={ready.usd} footnote={`${ready.days}d left`} />
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------
// My links
// ------------------------------------------------------------------------------------------------------------------

type ListSignature = { address: string; origin: string; issuedAt: number; signature: Hex };

const STATUS: Record<PublicLink["status"], { label: string; tone: "wait" | "done" | "off" | "warn" }> = {
  open: { label: "Waiting", tone: "wait" },
  claiming: { label: "Being claimed", tone: "wait" },
  claimed: { label: "Claimed", tone: "done" },
  cancelled: { label: "Cancelled", tone: "off" },
  used: { label: "Cancelled", tone: "off" },
  expired: { label: "Expired", tone: "off" },
  short: { label: "Needs a top-up", tone: "warn" },
  unapproved: { label: "Needs approval", tone: "warn" },
  paused: { label: "Paused by issuer", tone: "warn" },
};
const CANCELLABLE = new Set<PublicLink["status"]>(["open", "short", "unapproved", "paused"]);

function MyLinks() {
  const auth = useAuth();
  const [links, setLinks] = useState<PublicLink[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (fresh: boolean) => {
      if (!auth.address) return;
      setError(null);
      const address = auth.address.toLowerCase();
      try {
        let signed = readJson<ListSignature>(LIST_STORAGE);
        const now = Math.floor(Date.now() / 1000);
        const origin = window.location.origin;
        if (!signed || signed.address !== address || signed.origin !== origin || now - signed.issuedAt > LIST_SIGNATURE_SECONDS - 600) {
          if (!fresh) return; // only ask for a signature when the person taps the button
          setBusy("sign");
          const wallet = await auth.walletClient();
          const signature = await wallet.signMessage({ account: getAddress(address), message: listMessage(origin, address, now) });
          signed = { address, origin, issuedAt: now, signature };
          writeJson(LIST_STORAGE, signed);
        }
        setBusy("load");
        const response = await fetch("/api/send/mine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(signed) });
        const body = (await response.json()) as { links?: PublicLink[]; error?: string };
        if (response.status === 401) writeJson(LIST_STORAGE, null);
        if (!response.ok || !body.links) throw new Error(body.error ?? "Your links could not be loaded.");
        setLinks(body.links);
        // Keys of links that can no longer be claimed are no use to anyone: drop them from this device.
        const keys = readJson<Record<string, string>>(KEYS_STORAGE) ?? {};
        const live = new Set(body.links.filter((l) => CANCELLABLE.has(l.status) || l.status === "claiming").map((l) => l.id));
        const known = new Set(body.links.map((l) => l.id));
        writeJson(KEYS_STORAGE, Object.fromEntries(Object.entries(keys).filter(([id]) => live.has(id) || !known.has(id))));
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "Your links could not be loaded.";
        setError(/reject|denied|cancel/i.test(message) ? "You cancelled in your wallet." : message.slice(0, 200));
      } finally {
        setBusy(null);
      }
    },
    [auth],
  );

  // With a signature from earlier today, the list loads by itself.
  useEffect(() => {
    const timer = setTimeout(() => void load(false), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function cancel(link: PublicLink) {
    if (!auth.address) return;
    setBusy(link.id);
    setError(null);
    try {
      const nonce = BigInt(link.nonce);
      const wallet = await auth.walletClient();
      const hash = await wallet.writeContract({
        account: getAddress(auth.address),
        chain: wallet.chain,
        address: PERMIT2,
        abi: PERMIT2_ABI,
        functionName: "invalidateUnorderedNonces",
        args: [nonce >> 8n, 1n << (nonce & 255n)],
      });
      const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("The cancel failed onchain.");
      await load(false);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "The cancel did not go through.";
      setError(/reject|denied|cancel/i.test(message) ? "You cancelled in your wallet. The link still works." : message.slice(0, 200));
    } finally {
      setBusy(null);
    }
  }

  if (!auth.authenticated || !auth.address) {
    return (
      <div className={styles.empty}>
        <p>Log in to see the links you sent.</p>
        <button className="btn btn-main" onClick={auth.login}>
          Log in
        </button>
      </div>
    );
  }
  if (!links) {
    return (
      <div className={styles.empty}>
        <p>Your links stay private: sign once to show them here (good for a few hours, no gas).</p>
        {error ? <p className={styles.error}>{error}</p> : null}
        <button className="btn btn-main" onClick={() => void load(true)} disabled={busy !== null}>
          {busy === "sign" ? "Sign in your wallet…" : busy === "load" ? "Loading…" : "Show my links"}
        </button>
      </div>
    );
  }

  const keys = readJson<Record<string, string>>(KEYS_STORAGE) ?? {};
  const sentUsd = links.filter((l) => l.status === "claimed").reduce((sum, l) => sum + (Number(l.amount) / 10 ** l.decimals) * (l.priceUsd ?? 0), 0);
  return (
    <div className={styles.links}>
      <div className={styles.stats}>
        <div>
          <span>Claimed</span>
          <b>{links.filter((l) => l.status === "claimed").length}</b>
        </div>
        <div>
          <span>Waiting</span>
          <b>{links.filter((l) => l.status === "open" || l.status === "claiming").length}</b>
        </div>
        <div>
          <span>Value claimed (today&apos;s prices)</span>
          <b>{money(sentUsd)}</b>
        </div>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {links.length === 0 ? <p className={styles.notice}>No links yet.</p> : null}
      <ul className={styles.list}>
        {links.map((link) => {
          const amount = Number(link.amount) / 10 ** link.decimals;
          const status = STATUS[link.status];
          const fragment = keys[link.id];
          return (
            <li key={link.id} className={styles.item}>
              <TokenAvatar token={{ symbol: link.symbol, kind: "stock", imageUrl: link.imageUrl }} size={30} />
              <div className={styles.itemMain}>
                <div className={styles.itemTop}>
                  <b>
                    {units(amount)} {link.symbol}
                  </b>
                  {link.priceUsd ? <span className={styles.dim}>{money(amount * link.priceUsd)}</span> : null}
                  <span className={`${styles.pill} ${styles[status.tone]}`}>{status.label}</span>
                </div>
                <div className={styles.itemNote}>{link.note ?? (link.fromName ? `From ${link.fromName}` : "No note")}</div>
                <div className={styles.dim}>
                  {link.status === "claimed" && link.recipient
                    ? `Claimed by ${link.recipient.slice(0, 6)}…${link.recipient.slice(-4)}`
                    : link.status === "expired"
                      ? "Expired, the stock stayed in your wallet"
                      : `Expires ${new Date(link.deadline * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`}
                </div>
              </div>
              <div className={styles.itemActions}>
                {link.status === "claimed" && link.claimTx ? (
                  <a className="btn btn-quiet btn-sm" href={explorerTx(link.claimTx)} target="_blank" rel="noreferrer">
                    Details
                  </a>
                ) : null}
                {CANCELLABLE.has(link.status) && fragment ? <CopyButton value={`${SITE_URL}/g/${link.id}#${fragment}`} label="Copy link" /> : null}
                {CANCELLABLE.has(link.status) ? (
                  <button type="button" className={`btn btn-quiet btn-sm ${styles.danger}`} onClick={() => void cancel(link)} disabled={busy !== null}>
                    {busy === link.id ? "Cancelling…" : "Cancel"}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <p className={styles.fine}>&quot;Copy link&quot; only works on the device that made the link: its key is kept on this device until the link closes, and never by Veul. Cancel costs a little gas (about $0.01).</p>
    </div>
  );
}

