import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Damped springs for Liquid Glass motion (web). Each step is the exact solution of the spring
 * equation, not an Euler guess, so a long or uneven frame never makes it jitter or blow up, and a
 * new target mid-flight carries the current speed over — the motion never restarts from zero.
 *
 * Components keep their springs in a ref and write the result straight onto their DOM node from
 * `animate()`, so a moving thumb or tab costs no React render. One shared frame loop runs only while
 * some spring still moves.
 */

export type SpringConfig = { omega: number; zeta: number };

/** Named feels, after the Liquid Glass kit's own (engine.ts SPRINGS): stiffness and damping. */
export const SPRINGS = {
  /** A press going in: quick, a little bounce. */
  press: { omega: 16, zeta: 0.6 },
  /** A held thing following the pointer: tight, no wobble, a touch of smoothing. */
  drag: { omega: 40, zeta: 1 },
  /** A highlight sliding to a new place. */
  slide: { omega: 14, zeta: 0.75 },
  /** The same slide outside Liquid Glass: smooth, no overshoot. */
  glide: { omega: 16, zeta: 1 },
  /** A switch knob crossing its track (the kit's knobBounce 0.3). */
  knob: { omega: 15, zeta: 0.7 },
  /** A slider thumb following its value: quick and without overshoot (the kit's motionSmoothing). */
  value: { omega: 30, zeta: 1 },
  /** Letting go: softer, visible bounce. */
  release: { omega: 13, zeta: 0.42 },
} as const satisfies Record<string, SpringConfig>;

export class Spring {
  value: number;
  velocity = 0;
  target: number;
  config: SpringConfig;

  constructor(value: number, config: SpringConfig) {
    this.value = value;
    this.target = value;
    this.config = config;
  }

  /** Jump without motion (first layout, reduced motion). */
  set(value: number) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  step(dt: number) {
    const { omega: w, zeta: z } = this.config;
    const x0 = this.value - this.target;
    const v0 = this.velocity;
    if (z < 1) {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt);
      const b = (v0 + z * w * x0) / wd;
      const c = Math.cos(wd * dt);
      const s = Math.sin(wd * dt);
      this.value = this.target + e * (x0 * c + b * s);
      this.velocity = e * (-z * w * (x0 * c + b * s) + wd * (-x0 * s + b * c));
    } else {
      // Critically damped (stiffer settings are treated the same: no overshoot either way).
      const e = Math.exp(-w * dt);
      const b = v0 + w * x0;
      this.value = this.target + (x0 + b * dt) * e;
      this.velocity = (b - w * (x0 + b * dt)) * e;
    }
  }

  /** At rest: within `scale × 5e-4` of the target and nearly still (the kit's own threshold). */
  settled(scale = 1) {
    return Math.abs(this.value - this.target) < 5e-4 * scale && Math.abs(this.velocity) < 5e-3 * scale;
  }

  /** Snaps the last hair of the way, so a settled spring rests exactly on its target. */
  finish() {
    this.value = this.target;
    this.velocity = 0;
  }
}

type Job = (dt: number) => boolean;
const jobs = new Set<Job>();
let frame = 0;
let last = 0;

function tick(now: number) {
  // Never more than 1/30 s at once: after a stall the motion resumes instead of teleporting.
  const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000));
  last = now;
  for (const job of Array.from(jobs)) if (!job(dt)) jobs.delete(job);
  frame = jobs.size ? requestAnimationFrame(tick) : 0;
}

/**
 * Runs `job` every frame until it returns false (it returns whether anything still moves). Adding
 * the same job again while it runs does nothing, so callers can kick it on every input event.
 */
export function animate(job: Job) {
  jobs.add(job);
  if (!frame && typeof requestAnimationFrame !== 'undefined') {
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
}

export const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A component's frame job, kicked with the returned function. Its identity never changes, so kicking
 * it again while it runs never runs it twice in one frame (which would step its springs at double
 * speed), and it always calls the `step` of the latest render.
 */
export function useFrameJob(step: Job): () => void {
  const latest = useRef(step);
  useLayoutEffect(() => {
    latest.current = step;
  });
  const [kick] = useState(() => {
    const job: Job = (dt) => latest.current(dt);
    return () => animate(job);
  });
  return kick;
}

export const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
