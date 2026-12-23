"use client";

import { useId, useState } from "react";
import styles from "./Landing.module.css";

/** Payback estimator for the bento: a volume slider and the monthly payback as a big wide number. */
const PAYBACK_RATE = 0.0025;
// Slider steps, so small and large volumes are both easy to reach.
const VOLUMES = [500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000];

const money = (value: number, digits = 0) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value);

export function Estimator() {
  const [step, setStep] = useState(4);
  const inputId = useId();
  const volume = VOLUMES[step];
  const payback = volume * PAYBACK_RATE;
  const shown = payback < 100 ? money(payback, 2).replace(/\.00$/, "") : money(payback);

  return (
    <div className={styles.estimator}>
      <p className={styles.estimateNumber} aria-live="polite">
        {shown}
        <span>a month back in stock</span>
      </p>
      <label htmlFor={inputId} className={styles.estimateLabel}>
        Monthly volume <strong>{money(volume)}</strong>
      </label>
      <input
        id={inputId}
        type="range"
        min={0}
        max={VOLUMES.length - 1}
        step={1}
        value={step}
        onChange={(event) => setStep(Number(event.target.value))}
        className={styles.range}
        style={{ "--fill": `${(step / (VOLUMES.length - 1)) * 100}%` } as React.CSSProperties}
        aria-valuetext={money(volume)}
      />
    </div>
  );
}
