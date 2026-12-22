import { useEffect, useRef, type ReactNode } from 'react';
import { View, type ViewInstance } from 'react-native';

/** How long a deleted message takes to turn to dust and close its gap. */
export const DISSOLVE_MS = 760;
const SVG_NS = 'http://www.w3.org/2000/svg';
let count = 0;

/**
 * Web only: a deleted message turns to powder, like Telegram's. A fine noise breaks the picture into
 * grains, scatters them further and further and wears them away; then the row's gap closes. The noise
 * runs in an SVG filter written straight onto the DOM each frame, so React renders nothing meanwhile.
 */
export function Dissolve({ children }: { children: ReactNode }) {
  const ref = useRef<ViewInstance>(null);
  useEffect(() => {
    const el = ref.current as unknown as HTMLElement | null;
    if (!el) return;
    const height = el.offsetHeight;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const id = `flock-dust-${++count}`;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.position = 'absolute';
    svg.innerHTML = `<filter id="${id}" x="-10%" y="-60%" width="120%" height="220%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves="1" seed="${count % 50}" result="noise"/>
      <feDisplacementMap in="SourceGraphic" in2="noise" xChannelSelector="R" yChannelSelector="G" scale="0" result="dust"/>
      <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 12 0 0" result="grain"/>
      <feComposite in="dust" in2="grain" operator="in"/>
    </filter>`;
    const scatter = svg.querySelector('feDisplacementMap')!;
    const grain = svg.querySelector('feColorMatrix')!;
    if (!still) {
      document.body.appendChild(svg);
      el.style.filter = `url(#${id})`;
    }
    let frame = 0;
    const started = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, Math.max(0, now - started) / DISSOLVE_MS);
      const dust = Math.min(1, p / 0.75);
      if (!still) {
        scatter.setAttribute('scale', (150 * dust * dust).toFixed(1));
        // Grains whose noise is under a rising threshold are gone (the noise sits mostly in 0.2–0.8).
        grain.setAttribute('values', `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 12 0 ${(-12 * (0.1 + 0.62 * dust)).toFixed(2)}`);
      }
      el.style.opacity = String(still ? 1 - dust : Math.min(1, (1 - dust) * 2.5));
      const close = Math.max(0, (p - 0.7) / 0.3);
      if (close) el.style.height = `${height * (1 - close) * (1 - close)}px`;
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      svg.remove();
    };
  }, []);
  return (
    <View ref={ref} pointerEvents="none" aria-hidden {...({ dataSet: { dissolve: '1' } } as object)}>
      {children}
    </View>
  );
}
