import { prefersReducedMotion } from '@/lib/spring';

/** Slow to start, quick in the middle, slow to stop. */
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Web: scrolls to `top` on a smooth speed curve; the browser's own smooth scroll moves a long way at
 * nearly one speed (Flock Issues). Returns what stops it part-way.
 */
export function glideScroll(node: HTMLElement, top: number): () => void {
  const from = node.scrollTop;
  const way = top - from;
  if (Math.abs(way) < 2 || prefersReducedMotion()) {
    node.scrollTop = top;
    return () => {};
  }
  const duration = Math.min(1100, 380 + Math.sqrt(Math.abs(way)) * 9);
  let frame = 0;
  let started = 0;
  const step = (now: number) => {
    started ||= now;
    const t = Math.min(1, (now - started) / duration);
    node.scrollTop = from + way * ease(t);
    if (t < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
