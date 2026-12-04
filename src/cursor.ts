// Custom pointer for the map (or the whole site): a drawn shape (SVG data URL) or your own image.
// Applied through CSS variables (--map-cursor / --map-cursor-hover) so every map picks it up.
import { config, type CursorStyle } from './config';

function themeColor(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function cursorColor(): string {
  const c = config.cursorColor;
  if (c.startsWith('#')) return c;
  return c === 'text' ? themeColor('--text-color', '#d1d0c5') : themeColor('--main-color', '#e2b714');
}

/** SVG markup of a drawn cursor (`hot` = the hover version: a little bolder). */
export function cursorSvg(style: CursorStyle, color: string, size: number, hot = false): string {
  const s = Math.max(12, Math.min(64, Math.round(size)));
  const c = s / 2;
  const halo = themeColor('--bg-color', '#323437');
  const w = hot ? 2.4 : 1.8; // stroke width
  const parts: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number) => parts.push(
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${halo}" stroke-width="${w + 2}" stroke-linecap="round"/>`,
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`,
  );
  const dot = (r: number) => parts.push(`<circle cx="${c}" cy="${c}" r="${r + 1.2}" fill="${halo}"/>`, `<circle cx="${c}" cy="${c}" r="${r}" fill="${color}"/>`);
  const ring = (r: number) => parts.push(
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${halo}" stroke-width="${w + 2}"/>`,
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"/>`,
  );
  const cross = (gap: number) => {
    const e = 2;
    line(c, e, c, c - gap); line(c, c + gap, c, s - e);
    line(e, c, c - gap, c); line(c + gap, c, s - e, c);
  };
  switch (style) {
    case 'crosshair': cross(Math.max(2.5, s * 0.12)); if (hot) dot(1.4); break;
    case 'dot': dot(Math.max(2.5, s * (hot ? 0.2 : 0.15))); break;
    case 'ring': ring(s / 2 - 3); dot(hot ? 2.2 : 1.4); break;
    case 'crossdot': cross(Math.max(4, s * 0.2)); dot(Math.max(1.6, s * (hot ? 0.09 : 0.07))); break;
    default: return '';
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">${parts.join('')}</svg>`;
}

const url = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

/** Put the configured cursor into the CSS variables (call after the theme or a cursor setting changes). */
export function applyCursor(): void {
  const root = document.documentElement;
  const st = root.style;
  root.dataset.cursorScope = config.cursorScope;
  if (config.cursorStyle === 'default' || (config.cursorStyle === 'image' && !config.cursorImage)) {
    st.removeProperty('--map-cursor');
    st.removeProperty('--map-cursor-hover');
    root.dataset.cursor = 'default';
    return;
  }
  root.dataset.cursor = 'custom';
  if (config.cursorStyle === 'image') {
    // the image was scaled to at most 64 px when it was picked
    const img = new Image();
    img.onload = () => {
      const [hx, hy] = config.cursorHot === 'tip' ? [0, 0] : [Math.floor(img.width / 2), Math.floor(img.height / 2)];
      const v = `url("${config.cursorImage}") ${hx} ${hy}, crosshair`;
      st.setProperty('--map-cursor', v);
      st.setProperty('--map-cursor-hover', v);
    };
    img.src = config.cursorImage;
    return;
  }
  const s = Math.max(12, Math.min(64, Math.round(config.cursorSize)));
  const col = cursorColor();
  const h = Math.floor(s / 2);
  st.setProperty('--map-cursor', `${url(cursorSvg(config.cursorStyle, col, s))} ${h} ${h}, crosshair`);
  st.setProperty('--map-cursor-hover', `${url(cursorSvg(config.cursorStyle, col, s, true))} ${h} ${h}, pointer`);
}

/** Read a picked image file, scale it to fit `max` px, and return it as a PNG data URL. */
export function imageToCursor(file: File, max = 64): Promise<string> {
  return new Promise((ok, fail) => {
    if (!file.type.startsWith('image/')) { fail(new Error('画像ファイルではありません')); return; }
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(src);
      ok(cv.toDataURL('image/png'));
    };
    img.onerror = () => { URL.revokeObjectURL(src); fail(new Error('画像を読み込めませんでした')); };
    img.src = src;
  });
}
