"use client";

import { useEffect, useRef } from "react";

/**
 * The "planet" behind the hero, after elyx.design: rows of dots on a curved horizon, in perspective, drifting
 * slowly sideways as if the surface turns. Dots fade out toward the middle, where the product window sits.
 * Drawn on a canvas sized to its box; it fades in once drawn, pauses off screen, and holds still for reduced motion.
 *
 * horizon: where the curve's top sits, as a share of the height. flip: draw the curve hanging down (footer).
 */
export function PlanetDots({ className, horizon = 0.46, flip = false }: { className?: string; horizon?: number; flip?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let frame = 0;
    let visible = true;

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const ROWS = 26;

    const draw = (time: number) => {
      context.clearRect(0, 0, width, height);
      const top = height * horizon;
      const depthSpan = height * (flip ? 0.7 : 0.5);
      const sag = Math.min(height * 0.12, width * 0.08);

      for (let row = 0; row < ROWS; row++) {
        const share = row / (ROWS - 1);
        const depth = share * share; // rows get further apart toward the viewer
        const gap = 7 + share * 20;
        const radius = 0.45 + share * 1.25;
        const drift = ((time * 0.006 * (0.35 + share)) % gap + gap) % gap;
        // Rows fade out away from the horizon: downward in the hero, upward in the footer.
        const rowAlpha = flip ? 0.95 - share * 0.85 : 0.75 - share * 0.55;

        for (let x = -gap; x < width + gap; x += gap) {
          const dotX = x + drift;
          const across = (dotX - width / 2) / (width / 2); // -1 at the left edge, 1 at the right
          const curve = sag * across * across * (1 - share * 0.4);
          const dotY = flip ? top - depth * depthSpan + curve : top + depth * depthSpan + curve;
          if (dotY < -4 || dotY > height + 4) continue;
          const side = Math.min(1, Math.max(0, Math.abs(across) * 1.6 - 0.25));
          const alpha = rowAlpha * side;
          if (alpha < 0.02) continue;
          context.fillStyle = `rgba(190, 228, 255, ${alpha.toFixed(3)})`;
          context.beginPath();
          context.arc(dotX, dotY, radius, 0, Math.PI * 2);
          context.fill();
        }
      }
    };

    const loop = (time: number) => {
      draw(time);
      if (!still && visible) frame = requestAnimationFrame(loop);
    };

    resize();
    draw(0);
    canvas.dataset.state = "drawn";
    if (!still) frame = requestAnimationFrame(loop);

    const onResize = () => {
      resize();
      draw(performance.now());
    };
    window.addEventListener("resize", onResize);

    // Stop drawing while the hero is off screen.
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      cancelAnimationFrame(frame);
      if (visible && !still) frame = requestAnimationFrame(loop);
    });
    observer.observe(canvas);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [horizon, flip]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
