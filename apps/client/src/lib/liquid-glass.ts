/**
 * Liquid Glass, "Full" quality: the parts plain CSS cannot do. Web only; Lite never starts it.
 *
 * Every glass surface carries its material in the inline custom property `--lq` (set by `material()`
 * in theme.ts). This module finds those elements and gives them:
 * - Refraction at the rim (Chromium only, through an SVG filter in backdrop-filter): a displacement
 *   map drawn for the element's own size and corner radius bends what is behind the glass near the
 *   edge, like the thick rounded rim of a lens, while the middle stays clear. Small controls also split
 *   the colours a little at the very edge (dispersion). The bezel profile, `bend × (1 − √((2 − x)·x))`
 *   for a point `x` of the bezel width in from the edge, follows Glisse (MIT, github.com/0kzh/glisse).
 * - A light that follows the mouse across the glass (pointer devices only).
 * - Controls that squish when pressed, stretch a little toward a drag, and bounce back on a spring,
 *   with a soft light where the press landed. The animation runs only while something moves.
 * The render cost when nothing moves is zero: no loop runs at rest.
 */

type Kind = 'chrome' | 'float' | 'card' | 'bubble' | 'tint' | 'lens' | 'gem' | 'pearl' | 'inset' | 'drop';
const REFRACT: ReadonlySet<string> = new Set(['chrome', 'float', 'card', 'lens', 'drop']);
const LIT: ReadonlySet<string> = new Set(['chrome', 'float', 'card', 'bubble', 'lens']);
const PRESS: ReadonlySet<string> = new Set(['lens', 'tint', 'gem', 'inset']);
const MARKER = '[style*="--lq:"]';
const SVG_NS = 'http://www.w3.org/2000/svg';

type Tracked = { kind: string; key: string | null; w: number; h: number; lit: boolean };
const tracked = new Map<HTMLElement, Tracked>();
const filters = new Map<string, SVGFilterElement>();
let running = false;
let refractOn = false;
let svg: SVGSVGElement | null = null;
let mutations: MutationObserver | null = null;
let sizes: ResizeObserver | null = null;
let scanTimer: ReturnType<typeof setTimeout> | null = null;
let reduceMotion = false;

const kindOf = (el: HTMLElement) => el.style.getPropertyValue('--lq').trim();

export function startLiquid(options: { refract: boolean }) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  refractOn = options.refract;
  if (running) {
    scheduleScan(0);
    return;
  }
  running = true;
  reduceMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  sizes = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      const box = entry.borderBoxSize?.[0];
      const w = box ? box.inlineSize : el.offsetWidth;
      const h = box ? box.blockSize : el.offsetHeight;
      const t = tracked.get(el);
      if (!t) continue;
      t.w = w;
      t.h = h;
      refract(el, t);
    }
  });
  mutations = new MutationObserver((records) => {
    // Our own writes (the filter, the lights, the spring) change style attributes too: those alone
    // need no scan as long as the element still has its filter.
    for (const r of records) {
      if (r.type === 'childList') return scheduleScan(200);
      const el = r.target as HTMLElement;
      const t = tracked.get(el);
      if (!t) {
        if (el.style?.getPropertyValue('--lq')) return scheduleScan(200);
        continue;
      }
      if (kindOf(el) !== t.kind || (t.key && !el.style.backdropFilter.includes(`#${t.key}`))) return scheduleScan(120);
    }
  });
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave);
  document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', onPointerUp, { passive: true });
  scheduleScan(0);
}

export function stopLiquid() {
  if (!running) return;
  running = false;
  mutations?.disconnect();
  sizes?.disconnect();
  mutations = null;
  sizes = null;
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = null;
  window.removeEventListener('pointermove', onPointerMove);
  document.removeEventListener('pointerleave', onPointerLeave);
  document.removeEventListener('pointerdown', onPointerDown, { capture: true });
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerUp);
  for (const [el] of tracked) release(el);
  tracked.clear();
  springs.clear();
  filters.clear();
  svg?.parentElement?.remove();
  svg = null;
}

function scheduleScan(delay: number) {
  if (!running || scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scan();
  }, delay);
}

function scan() {
  if (!running) return;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(MARKER))) {
    const kind = kindOf(el);
    const t = tracked.get(el);
    if (!t) {
      tracked.set(el, { kind, key: null, w: el.offsetWidth, h: el.offsetHeight, lit: false });
      sizes?.observe(el);
    } else if (t.kind !== kind || (t.key && !el.style.backdropFilter.includes(`#${t.key}`))) {
      t.kind = kind;
      t.key = null;
      refract(el, t);
    }
  }
  for (const el of Array.from(tracked.keys())) {
    if (el.isConnected && kindOf(el)) continue;
    sizes?.unobserve(el);
    if (el.isConnected) release(el);
    tracked.delete(el);
  }
  // Filters nobody uses any more go (a resized window leaves the old sizes behind).
  const used = new Set<string>();
  for (const [, t] of tracked) if (t.key) used.add(t.key);
  for (const [key, f] of filters) {
    if (used.has(key)) continue;
    f.remove();
    filters.delete(key);
  }
}

/** Takes off what this module put on an element (the filter, lights and spring). */
function release(el: HTMLElement) {
  const bf = el.style.backdropFilter;
  if (bf.includes('url(')) el.style.backdropFilter = bf.replace(/url\([^)]*\)\s*/g, '');
  for (const p of ['--lq-cx', '--lq-cy', '--lq-c', '--lq-x', '--lq-y', '--lq-p', 'translate', 'scale']) el.style.removeProperty(p);
}

// ---------- refraction ----------

function refract(el: HTMLElement, t: Tracked) {
  if (!refractOn || !REFRACT.has(t.kind)) return;
  const base = el.style.backdropFilter.replace(/url\([^)]*\)\s*/g, '').trim();
  // Solid glass (reduce transparency) has no backdrop filter: nothing to bend.
  if (!base || t.w < 16 || t.h < 16) return;
  const radius = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, t.w / 2, t.h / 2);
  // A square bar along the window's edge (the phone header, the tab bar) has no rounded rim to bend.
  if (radius < 6) return;
  // Sizes are rounded so a few pixels of difference share a map; feImage stretches it to fit.
  const step = Math.max(t.w, t.h) > 240 ? 4 : 2;
  const w = Math.max(16, Math.round(t.w / step) * step);
  const h = Math.max(16, Math.round(t.h / step) * step);
  const r = Math.round(radius);
  const key = `flock-lq-${t.kind}-${w}x${h}-${r}`;
  if (!filters.has(key)) makeFilter(key, t.kind as Kind, w, h, r);
  t.key = key;
  el.style.backdropFilter = `url(#${key}) ${base}`;
}

/** How deep the rounded rim is and how far it pulls the picture in, by material and size. */
function bezel(kind: Kind, w: number, h: number) {
  const short = Math.min(w, h);
  if (kind === 'drop') {
    // A clear drop is rim almost to the middle: it bends and magnifies what it sits on.
    const depth = Math.max(6, short * 0.5);
    return { depth, bend: depth * 0.95, split: 0.22 };
  }
  if (kind === 'lens') {
    // A small control is mostly rim, like a drop of water.
    const depth = Math.max(6, Math.min(18, short * 0.42));
    return { depth, bend: depth * 0.85, split: 0.18 };
  }
  const depth = Math.max(8, Math.min(kind === 'float' ? 24 : 20, short * 0.3));
  return { depth, bend: depth * (kind === 'float' ? 1 : 0.9), split: w * h < 150_000 ? 0.1 : 0 };
}

function makeFilter(key: string, kind: Kind, w: number, h: number, r: number) {
  if (!svg) {
    const holder = document.createElement('div');
    holder.id = 'flock-liquid-svg';
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    holder.appendChild(svg);
    document.body.appendChild(holder);
  }
  const { depth, bend, split: wanted } = bezel(kind, w, h);
  const scale = bend * 2;
  // The colours part by at most about a pixel either way: a wider split (it reached ~24px on a clear
  // drop over the tab bar) paints red and green fringes around the glass and rainbow labels under it.
  const split = wanted ? Math.min(wanted, 1.2 / scale) : 0;
  const map = displacementMap(w, h, r, depth, bend);
  const f = document.createElementNS(SVG_NS, 'filter');
  f.id = key;
  for (const [k, v] of Object.entries({
    x: '0',
    y: '0',
    width: String(w),
    height: String(h),
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  }))
    f.setAttribute(k, v);
  const image = `<feImage href="${map}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>`;
  const shift = (s: number, result: string) =>
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${s.toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="${result}"/>`;
  f.innerHTML = split > 0.004
    ? `${image}${shift(scale * (1 + split), 'dr')}${shift(scale, 'dg')}${shift(scale * (1 - split), 'db')}
       <feColorMatrix in="dr" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>
       <feColorMatrix in="dg" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>
       <feColorMatrix in="db" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>
       <feBlend in="r" in2="g" mode="screen" result="rg"/><feBlend in="rg" in2="b" mode="screen"/>`
    : `${image}${shift(scale, 'out')}`;
  svg!.appendChild(f);
  filters.set(key, f);
}

/**
 * The displacement map: red and green say how far (around mid-grey) each point looks sideways and
 * up/down. Inside the rim a point looks inward, most at the very edge, fading to nothing at the
 * inner edge of the rim; the middle is untouched.
 */
function displacementMap(w: number, h: number, r: number, depth: number, bend: number): string {
  const s = w * h > 160_000 ? 0.5 : 1;
  const cw = Math.max(1, Math.round(w * s));
  const ch = Math.max(1, Math.round(h * s));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(cw, ch);
  const data = img.data;
  const hw = w / 2;
  const hh = h / 2;
  for (let py = 0; py < ch; py++) {
    const y = (py + 0.5) / s - hh;
    const ay = Math.abs(y);
    const qy = ay - (hh - r);
    for (let px = 0; px < cw; px++) {
      const x = (px + 0.5) / s - hw;
      const ax = Math.abs(x);
      const qx = ax - (hw - r);
      let dist: number;
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy) || 1;
        dist = r - l;
        nx = qx / l;
        ny = qy / l;
      } else if (qx >= qy) {
        dist = hw - ax;
        nx = 1;
      } else {
        dist = hh - ay;
        ny = 1;
      }
      let dx = 0;
      let dy = 0;
      if (dist >= 0 && dist < depth) {
        const k = dist / depth;
        const mag = bend * (1 - Math.sqrt((2 - k) * k));
        // Look inward: against the outward normal.
        dx = -nx * Math.sign(x) * mag;
        dy = -ny * Math.sign(y) * mag;
      }
      const i = (py * cw + px) * 4;
      data[i] = Math.round(127.5 + (dx / (bend * 2)) * 255);
      data[i + 1] = Math.round(127.5 + (dy / (bend * 2)) * 255);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

// ---------- the light that follows the mouse ----------

let pointer: { x: number; y: number } | null = null;
let lightFrame = 0;
const REACH = 140;

function onPointerMove(e: PointerEvent) {
  if (held && e.pointerId === held.id) pull(e);
  if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
  pointer = { x: e.clientX, y: e.clientY };
  if (!lightFrame) lightFrame = requestAnimationFrame(paintLight);
}

function onPointerLeave() {
  pointer = null;
  if (!lightFrame) lightFrame = requestAnimationFrame(paintLight);
}

function paintLight() {
  lightFrame = 0;
  // Read every box first, then write, so the browser lays out once.
  const writes: [HTMLElement, Tracked, number, number, boolean][] = [];
  for (const [el, t] of tracked) {
    if (!LIT.has(t.kind)) continue;
    const box = el.getBoundingClientRect();
    const near =
      !!pointer &&
      pointer.x > box.left - REACH &&
      pointer.x < box.right + REACH &&
      pointer.y > box.top - REACH &&
      pointer.y < box.bottom + REACH;
    if (near || t.lit) writes.push([el, t, pointer ? pointer.x - box.left : 0, pointer ? pointer.y - box.top : 0, near]);
  }
  for (const [el, t, x, y, near] of writes) {
    if (near) {
      el.style.setProperty('--lq-cx', `${Math.round(x)}px`);
      el.style.setProperty('--lq-cy', `${Math.round(y)}px`);
    }
    if (near !== t.lit) el.style.setProperty('--lq-c', near ? '1' : '0');
    t.lit = near;
  }
}

// ---------- press: squish, pull and bounce ----------

type Spring = { s: number; vs: number; x: number; vx: number; y: number; vy: number; ts: number; tx: number; ty: number; w: number; h: number; held: boolean };
const springs = new Map<HTMLElement, Spring>();
let held: { el: HTMLElement; id: number; x0: number; y0: number } | null = null;
let springFrame = 0;
let last = 0;

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const el = (e.target as Element | null)?.closest?.(MARKER) as HTMLElement | null;
  if (!el || !PRESS.has(kindOf(el))) return;
  const box = el.getBoundingClientRect();
  // The light rises where the press landed.
  el.style.setProperty('--lq-x', `${Math.round(e.clientX - box.left)}px`);
  el.style.setProperty('--lq-y', `${Math.round(e.clientY - box.top)}px`);
  el.style.setProperty('--lq-p', '1');
  held = { el, id: e.pointerId, x0: e.clientX, y0: e.clientY };
  if (reduceMotion) return;
  const sp = springs.get(el) ?? { s: 1, vs: 0, x: 0, vx: 0, y: 0, vy: 0, ts: 1, tx: 0, ty: 0, w: box.width, h: box.height, held: true };
  sp.w = box.width;
  sp.h = box.height;
  sp.held = true;
  // Big rows barely give; a small button gives more.
  sp.ts = 1 - Math.min(0.07, 3 / Math.max(sp.w, sp.h, 1));
  springs.set(el, sp);
  kick();
}

function pull(e: PointerEvent) {
  if (!held || reduceMotion) return;
  const sp = springs.get(held.el);
  if (!sp) return;
  const dx = e.clientX - held.x0;
  const dy = e.clientY - held.y0;
  const d = Math.hypot(dx, dy);
  // A rubber band: it follows at first, then resists; never more than a few pixels.
  const reach = Math.min(14, 4 + 0.15 * Math.max(sp.w, sp.h));
  const off = d ? reach * (1 - Math.exp((-d * 0.55) / reach)) : 0;
  sp.tx = d ? (dx / d) * off : 0;
  sp.ty = d ? (dy / d) * off : 0;
  kick();
}

function onPointerUp(e: PointerEvent) {
  if (!held || e.pointerId !== held.id) return;
  const el = held.el;
  held = null;
  el.style.setProperty('--lq-p', '0');
  const sp = springs.get(el);
  if (!sp) return;
  sp.held = false;
  sp.ts = 1;
  sp.tx = 0;
  sp.ty = 0;
  kick();
}

function kick() {
  if (springFrame) return;
  last = performance.now();
  springFrame = requestAnimationFrame(step);
}

/** One damped spring step; a held control is stiffer (press), a released one bouncier (release). */
function spring(v: number, vel: number, target: number, omega: number, zeta: number, dt: number): [number, number] {
  const a = -2 * zeta * omega * vel - omega * omega * (v - target);
  const nv = vel + a * dt;
  return [v + nv * dt, nv];
}

function step(now: number) {
  springFrame = 0;
  const dt = Math.min(0.032, (now - last) / 1000);
  last = now;
  for (const [el, sp] of springs) {
    const [omega, zeta] = sp.held ? [16, 0.6] : [13, 0.42];
    for (let i = 0; i < 2; i++) {
      [sp.s, sp.vs] = spring(sp.s, sp.vs, sp.ts, omega, zeta, dt / 2);
      [sp.x, sp.vx] = spring(sp.x, sp.vx, sp.tx, sp.held ? 40 : omega, sp.held ? 1 : zeta, dt / 2);
      [sp.y, sp.vy] = spring(sp.y, sp.vy, sp.ty, sp.held ? 40 : omega, sp.held ? 1 : zeta, dt / 2);
    }
    const settled =
      !sp.held &&
      Math.abs(sp.s - 1) < 5e-4 &&
      Math.abs(sp.vs) < 5e-3 &&
      Math.abs(sp.x) < 0.05 &&
      Math.abs(sp.y) < 0.05 &&
      Math.abs(sp.vx) + Math.abs(sp.vy) < 0.05;
    if (settled || !el.isConnected) {
      el.style.removeProperty('translate');
      el.style.removeProperty('scale');
      springs.delete(el);
      continue;
    }
    // Stretch along the pull, thinner across it, like a drop being drawn out.
    const off = Math.hypot(sp.x, sp.y);
    const stretch = Math.min(Math.max(sp.w, sp.h) < 72 ? 0.2 : 0.12, (0.5 * off) / Math.max(1, sp.w, sp.h));
    const ux = off ? Math.abs(sp.x) / off : 0;
    const uy = off ? Math.abs(sp.y) / off : 0;
    const sx = sp.s * (1 + stretch * ux - stretch * 0.5 * uy);
    const sy = sp.s * (1 + stretch * uy - stretch * 0.5 * ux);
    el.style.translate = `${sp.x.toFixed(2)}px ${sp.y.toFixed(2)}px`;
    el.style.scale = `${sx.toFixed(4)} ${sy.toFixed(4)}`;
  }
  if (springs.size) {
    springFrame = requestAnimationFrame(step);
  }
}
