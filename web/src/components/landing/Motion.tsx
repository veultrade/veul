"use client";

import { useEffect, useRef, useState, type ElementType, type ReactNode } from "react";

/**
 * Small motion helpers for the landing (after elyx.design's reveal pattern).
 *
 * Reveal: marks its element data-state="idle" once mounted, then "play" when it scrolls into view; the CSS runs a
 * staggered rise on children with the .rise class. Server HTML has no data-state, so without JavaScript (or with
 * reduced motion) everything is simply visible.
 */
export function Reveal({
  as: Tag = "div",
  className,
  children,
  threshold = 0.2,
  ...rest
}: {
  as?: ElementType;
  className?: string;
  children: ReactNode;
  threshold?: number;
  id?: string;
  "data-tone"?: "light" | "dark";
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = node.getBoundingClientRect();
    // Already on screen at mount (a reload halfway down): play at once instead of hiding it first.
    if (box.top < window.innerHeight * 0.9 && box.bottom > 0) {
      node.dataset.state = "play";
      return;
    }
    node.dataset.state = "idle";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          node.dataset.state = "play";
          observer.disconnect();
        }
      },
      { threshold },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [threshold]);

  return (
    <Tag ref={ref} className={className} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * Glass command chip, after elyx's "npm i" pill: shows a mono line and copies a value on click, with a short
 * "Copied" swap. Here it copies the claims contract address, so anyone can check it onchain.
 */
export function CopyCommand({ value, prompt, text, className, doneClassName }: { value: string; prompt: string; text: string; className: string; doneClassName: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  };

  return (
    <button type="button" className={className} data-state={state === "idle" ? undefined : "copied"} onClick={copy} aria-label={`Copy ${text}`}>
      <span data-part="prompt">{prompt}</span>
      <span data-part="text">{text}</span>
      <span className={doneClassName} aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy blocked" : ""}
      </span>
    </button>
  );
}
