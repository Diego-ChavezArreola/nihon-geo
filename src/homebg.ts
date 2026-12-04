// Home screen backdrop: Japan as a grid of dots (after the staggered-grid demos on animejs.com). The dots pop in
// from the middle, swell around the pointer, light up the prefecture under it, and a click (or, while you're
// idle, a random prefecture) sends a ripple through them. Static when the system asks for reduced motion.
import { geo, prefDef } from './map';
import { db } from './data';

type RGB = [number, number, number];
const W = 1000;
const GAP = 11; // px between dots
const LEVELS = 6; // colour steps (one fill per step per frame)

function hex(c: string): RGB {
  let h = c.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return Number.isNaN(n) ? [128, 128, 128] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a: RGB, b: RGB, t: number) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;
const easeOutBack = (t: number) => { const c = 1.9; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; };
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

interface Pref { code: string; name: string; path: Path2D; b: [[number, number], [number, number]]; c: [number, number]; hot: number }
interface Dot { x: number; y: number; pref: number; d0: number }
interface Wave { x: number; y: number; t0: number; amp: number }

export function homeBackground(host: HTMLElement): { destroy(): void } {
  const cv = document.createElement('canvas');
  cv.className = 'home-bg';
  cv.setAttribute('aria-hidden', 'true');
  host.prepend(cv);
  const ctx = cv.getContext('2d')!;
  const hit = document.createElement('canvas').getContext('2d')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let prefs: Pref[] = [];
  let dots: Dot[] = [];
  let w = 0, h = 0, dpr = 1, k = 1, ox = 0, oy = 0;
  let mx = -1, my = -1, sx = -1, sy = -1; // pointer, and its eased follower
  let hovered = -1;
  let waves: Wave[] = [];
  let born = 0, lastMove = 0, nextIdle = 0;
  let frame = 0, idleTimer = 0, alive = true;
  let col = { dot: [70, 70, 70] as RGB, main: [226, 183, 20] as RGB, text: [210, 210, 200] as RGB, bg: [30, 30, 30] as RGB, font: 'sans-serif' };

  const readColors = () => {
    const cs = getComputedStyle(document.documentElement);
    const v = (n: string) => hex(cs.getPropertyValue(n) || '#888');
    col = { dot: v('--sub-color'), main: v('--main-color'), text: v('--text-color'), bg: v('--bg-color'), font: cs.getPropertyValue('--font-jp') || 'sans-serif' };
    kick();
  };
  const mo = new MutationObserver(readColors);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  readColors();

  /** Lay the dot grid over Japan (map units → px; Japan a little taller than the screen, leaning right). */
  const layout = () => {
    if (!prefs.length || !w) return;
    const H = geo().H;
    k = Math.min((w * 0.95) / W, (h * 1.04) / H);
    ox = w / 2 - (W * k) / 2 + w * 0.06;
    oy = h / 2 - (H * k) / 2;
    const cx = ox + (W * k) / 2, cy = oy + (H * k) / 2;
    dots = [];
    for (let y = GAP / 2; y < h; y += GAP) {
      const row = Math.round(y / GAP);
      for (let x = GAP / 2 + (row % 2 ? GAP / 2 : 0); x < w; x += GAP) {
        const vx = (x - ox) / k, vy = (y - oy) / k;
        for (let i = 0; i < prefs.length; i++) {
          const b = prefs[i].b;
          if (vx < b[0][0] - 2 || vx > b[1][0] + 2 || vy < b[0][1] - 2 || vy > b[1][1] + 2) continue;
          // a dot belongs to land if its cell touches it (so small islands still get a dot)
          const r = (GAP * 0.38) / k;
          if (hit.isPointInPath(prefs[i].path, vx, vy) || hit.isPointInPath(prefs[i].path, vx + r, vy) || hit.isPointInPath(prefs[i].path, vx - r, vy)
            || hit.isPointInPath(prefs[i].path, vx, vy + r) || hit.isPointInPath(prefs[i].path, vx, vy - r)) {
            dots.push({ x, y, pref: i, d0: Math.hypot(x - cx, y - cy) });
            break;
          }
        }
      }
    }
  };

  const resize = () => {
    const r = host.getBoundingClientRect();
    w = r.width;
    h = Math.max(r.height, host.clientHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    layout();
    kick();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  // the overview meshes are built by the map workers at startup; wait for them (no work on the main thread)
  const gs = geo();
  void Promise.all(db.prefs.map((p) => gs.loadMeshes([{ def: prefDef(p.code), fill: true }], 'coarse', p.code).catch(() => {}))).then(() => {
    if (!alive) return;
    prefs = db.prefs.map((p) => {
      const def = prefDef(p.code);
      return { code: p.code, name: p.name, path: gs.hitPath(def, 'coarse') ?? new Path2D(), b: gs.bounds(def), c: gs.roughCenter(def), hot: 0 };
    });
    layout();
    born = performance.now();
    cv.classList.add('ready');
    kick();
  });

  const prefAt = (x: number, y: number) => {
    const vx = (x - ox) / k, vy = (y - oy) / k;
    for (let i = 0; i < prefs.length; i++) {
      const b = prefs[i].b;
      if (vx < b[0][0] || vx > b[1][0] || vy < b[0][1] || vy > b[1][1]) continue;
      if (hit.isPointInPath(prefs[i].path, vx, vy)) return i;
    }
    return -1;
  };
  const local = (e: PointerEvent): [number, number] => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const onMove = (e: PointerEvent) => {
    [mx, my] = local(e);
    if (sx < 0) { sx = mx; sy = my; }
    lastMove = performance.now();
    hovered = prefAt(mx, my);
    kick();
  };
  const onLeave = () => { mx = my = -1; hovered = -1; kick(); };
  const onDown = (e: PointerEvent) => {
    if (still || (e.target as HTMLElement).closest('button, a, input, .cat')) return;
    const [x, y] = local(e);
    waves.push({ x, y, t0: performance.now(), amp: 1 });
    kick();
  };
  host.addEventListener('pointermove', onMove);
  host.addEventListener('pointerleave', onLeave);
  host.addEventListener('pointerdown', onDown);

  function kick(): void {
    if (!frame && alive) frame = requestAnimationFrame(draw);
  }

  const SPEED = 0.55; // px per ms
  const BAND = 70; // ripple width (px)

  function draw(now: number): void {
    frame = 0;
    if (!w || !h || !dots.length) return;
    let busy = false;
    // the pointer's follower trails it a little (a soft, springy feel)
    if (mx >= 0) {
      sx += (mx - sx) * 0.18;
      sy += (my - sy) * 0.18;
      if (Math.abs(mx - sx) > 0.3 || Math.abs(my - sy) > 0.3) busy = true;
    }
    // hover glow per prefecture
    for (let i = 0; i < prefs.length; i++) {
      const p = prefs[i];
      const target = i === hovered ? 1 : 0;
      p.hot += (target - p.hot) * (target > p.hot ? 0.2 : 0.07);
      if (Math.abs(target - p.hot) > 0.004) busy = true;
      else p.hot = target;
    }
    // idle: now and then a ripple from a random prefecture
    if (!still && now - lastMove > 2500 && now - born > 2500 && !waves.length && now > nextIdle) {
      const p = prefs[Math.floor(Math.random() * prefs.length)];
      waves.push({ x: p.c[0] * k + ox, y: p.c[1] * k + oy, t0: now, amp: 0.7 });
      nextIdle = now + 3500 + Math.random() * 2500;
    }
    const reach = Math.hypot(w, h);
    waves = waves.filter((v) => (now - v.t0) * SPEED < reach + BAND);
    if (waves.length) busy = true;

    const intro = still ? 1e9 : now - born;
    const buckets: Path2D[] = Array.from({ length: LEVELS }, () => new Path2D());
    const pr = sx >= 0 && mx >= 0 ? 110 : 0; // pointer radius of influence
    const base = Math.max(1.1, GAP * 0.15);
    for (const d of dots) {
      // pop in from the middle, staggered by distance
      const a = still ? 1 : clamp01((intro - d.d0 * 1.1) / 520);
      if (a <= 0) { busy = true; continue; }
      const s = still ? 1 : easeOutBack(a);
      if (a < 1) busy = true;
      let x = d.x, y = d.y;
      let glow = prefs[d.pref].hot * 0.85;
      let grow = glow * 0.35;
      if (pr) {
        const dx = d.x - sx, dy = d.y - sy;
        const dist = Math.hypot(dx, dy);
        if (dist < pr) {
          const f = (1 - dist / pr) ** 2;
          grow += f * 0.9;
          glow = Math.max(glow, f * 0.5);
          if (dist > 0.01) { x += (dx / dist) * f * 5; y += (dy / dist) * f * 5; }
        }
      }
      for (const v of waves) {
        const r = (now - v.t0) * SPEED;
        const off = (Math.hypot(d.x - v.x, d.y - v.y) - r) / BAND;
        if (off < -1.5 || off > 1.5) continue;
        const f = Math.exp(-off * off * 3) * v.amp * clamp01(1 - r / (reach * 0.9));
        grow += f * 1.1;
        glow = Math.max(glow, f);
      }
      const rad = base * s * (1 + grow);
      const b = buckets[Math.min(LEVELS - 1, Math.round(glow * (LEVELS - 1)))];
      b.moveTo(x + rad, y);
      b.arc(x, y, rad, 0, Math.PI * 2);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let i = 0; i < LEVELS; i++) {
      ctx.fillStyle = mix(col.dot, col.main, i / (LEVELS - 1));
      ctx.globalAlpha = 0.6 + 0.4 * (i / (LEVELS - 1));
      ctx.fill(buckets[i]);
    }
    ctx.globalAlpha = 1;
    // keep the middle (the menu and its text) calm: the dots fade softly behind it
    ctx.save();
    ctx.translate(w / 2, h * 0.52);
    ctx.scale(1, 0.5);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 560);
    g.addColorStop(0, 'rgba(0,0,0,0.6)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = g;
    ctx.fillRect(-560, -560, 1120, 1120);
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    // the hovered prefecture's name, small and quiet next to it
    for (const p of prefs) {
      if (p.hot < 0.05) continue;
      const x = p.c[0] * k + ox, y = p.c[1] * k + oy;
      ctx.font = `700 ${Math.round(Math.max(15, Math.min(22, k * 22)))}px ${col.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = mix(col.bg, col.bg, 0);
      ctx.globalAlpha = p.hot * 0.9;
      ctx.strokeText(p.name, x, y - 6 * (1 - p.hot));
      ctx.fillStyle = mix(col.text, col.text, 0);
      ctx.fillText(p.name, x, y - 6 * (1 - p.hot));
      ctx.globalAlpha = 1;
    }
    if (busy) kick();
    else if (!still) {
      // nothing moving: sleep until the next idle ripple is due
      clearTimeout(idleTimer);
      idleTimer = window.setTimeout(kick, Math.max(300, nextIdle - now, 2600 - (now - lastMove), 2600 - (now - born)));
    }
  }

  return {
    destroy() {
      alive = false;
      cancelAnimationFrame(frame);
      clearTimeout(idleTimer);
      ro.disconnect();
      mo.disconnect();
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointerdown', onDown);
      cv.remove();
    },
  };
}
