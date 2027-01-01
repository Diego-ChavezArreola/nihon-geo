// Data loading: metadata, national base topology, lazily-loaded per-prefecture detail, landmarks, wiki.
import type { Topology, GeometryCollection, GeometryObject } from 'topojson-specification';

export interface Pref { code: string; name: string; kana: string; base: string; baseKana: string; region: string }
export interface Muni {
  code: string; pref: string; type: 'city' | 'ward' | 'special' | 'town' | 'village' | 'designated';
  name: string; display: string; kana: string; base: string; baseKana: string; suffixKana: string;
  city?: string; cityKana?: string; cityCode?: string; gun?: string; sub?: string; nt?: boolean;
  wards?: string[];
}
export interface Landmark {
  id: string; name: string; kana: string; alt: string[]; x: number; y: number; lat: number; lon: number;
  pref: string; muni: string; place: string; summary: string; image?: string; imageName?: string;
  wikiTitle: string; wikiUrl: string; video: { id: string; title: string; channel: string; length: string } | null;
}
interface Meta {
  prefectures: Pref[]; regions: [string, string[]][]; municipalities: Muni[]; designatedCities: Muni[];
}
export type Topo = Topology<{ [k: string]: GeometryCollection }>;
/** Wikimedia image: p = "<repo>/<hash path>/<file>" (URL-encoded), original width/height, optional caption. */
export interface WikiImg { p: string; w: number; h: number; c?: string }

export const db = {
  prefs: [] as Pref[],
  prefByCode: new Map<string, Pref>(),
  regions: [] as [string, string[]][],
  munis: [] as Muni[],
  muniByCode: new Map<string, Muni>(),
  designated: [] as Muni[],
  landmarks: [] as Landmark[],
  base: null as unknown as Topo,
  wiki: {} as Record<string, { t: string; s: string }>,
  media: {} as Record<string, WikiImg[]>,
  flags: {} as Record<string, string>,
  /** native recordings (local only: copyrighted, not in the repository) */
  audio: {} as Record<string, string>,
  /** text-to-speech clips for every place (public), accent from a dictionary where one lists the place */
  tts: {} as Record<string, string>,
  ttsGain: {} as Record<string, number>,
  /** official websites (Wikidata P856) */
  sites: {} as Record<string, string>,
  /** スーツ旅行 videos per prefecture */
  videos: {} as Record<string, { id: string; title: string; length: string }[]>,
  mediaReady: null as Promise<void> | null,
};

/** Thumbnail URL at a standard Wikimedia width (falls back to the original when it is smaller). */
export function wikiImg(img: WikiImg, width: number): string {
  if (img.w <= width) return `https://upload.wikimedia.org/wikipedia/${img.p}`;
  const i = img.p.indexOf('/');
  const repo = img.p.slice(0, i);
  const rest = img.p.slice(i + 1);
  const name = rest.slice(rest.lastIndexOf('/') + 1);
  return `https://upload.wikimedia.org/wikipedia/${repo}/thumb/${rest}/${width}px-${name}`;
}
export function commonsPage(img: WikiImg): string {
  return `https://commons.wikimedia.org/wiki/File:${img.p.slice(img.p.lastIndexOf('/') + 1)}`;
}
export function flagUrl(code: string): string | null {
  return db.flags[code] ? `flags/${code}.png` : null;
}

async function fetchJson<T>(url: string, onProgress?: (loaded: number) => void): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  if (!onProgress || !r.body) return r.json();
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded);
  }
  const all = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(all));
}

export async function loadCore(progress: (f: number) => void): Promise<void> {
  const BASE_SIZE = 2_500_000;
  let baseLoaded = 0;
  let others = 0;
  const tick = () => progress(Math.min(1, (baseLoaded / BASE_SIZE) * 0.8 + others * 0.05));
  const flagsP = fetchJson<Record<string, string>>('data/flags.json').catch(() => ({}));
  const [meta, base, landmarks, tts, ttsGain] = await Promise.all([
    fetchJson<Meta>('data/meta.json').then((m) => { others++; tick(); return m; }),
    fetchJson<Topo>('data/base.json', (l) => { baseLoaded = l; tick(); }),
    fetchJson<Landmark[]>('data/landmarks.json').then((m) => { others++; tick(); return m; }),
    fetchJson<Record<string, string>>('data/tts.json').catch(() => ({})),
    fetchJson<Record<string, number>>('data/tts-gain.json').catch(() => ({})),
  ]);
  db.prefs = meta.prefectures;
  db.prefByCode = new Map(meta.prefectures.map((p) => [p.code, p]));
  db.regions = meta.regions;
  db.munis = meta.municipalities;
  db.designated = meta.designatedCities.map((d) => ({ ...d, type: 'designated' as const }));
  db.muniByCode = new Map([...meta.municipalities, ...db.designated].map((m) => [m.code, m]));
  db.landmarks = landmarks;
  db.base = base;
  db.tts = tts;
  db.ttsGain = ttsGain;
  db.flags = await flagsP;
  progress(1);
  fetchJson<Record<string, string>>('data/audio.json').then((a) => { db.audio = a; }).catch(() => {});
  fetchJson<Record<string, string>>('data/sites.json').then((a) => { db.sites = a; }).catch(() => {});
  fetchJson<typeof db.videos>('data/videos.json').then((a) => { db.videos = a; }).catch(() => {});
  db.mediaReady = fetchJson<Record<string, WikiImg[]>>('data/media.json').then((m) => { db.media = m; }).catch(() => {});
  // wiki summaries are only needed for 自由探索 – load in the background
  fetchJson<Record<string, { t: string; s: string }>>('data/wiki.json').then((w) => (db.wiki = w)).catch(() => {});
}

const detailCache = new Map<string, Promise<Topo>>();
export function loadDetail(pref: string): Promise<Topo> {
  let p = detailCache.get(pref);
  if (!p) {
    p = fetchJson<Topo>(`data/detail/${pref}.json`);
    detailCache.set(pref, p);
  }
  return p;
}

/** Geometry objects of a topology, indexed by id (municipality code). */
export function indexTopo(t: Topo): Map<string, GeometryObject> {
  const m = new Map<string, GeometryObject>();
  const obj = Object.values(t.objects)[0];
  for (const g of obj.geometries) m.set(String(g.id), g);
  return m;
}

/** Display name for a code: prefecture code (2 digits) or municipality code. */
export function nameOf(code: string): string {
  if (code.length === 2) return db.prefByCode.get(code)?.name ?? code;
  const m = db.muniByCode.get(code);
  return m ? m.display : code;
}
export function readingOf(code: string): string {
  if (code.length === 2) return db.prefByCode.get(code)?.kana ?? '';
  const m = db.muniByCode.get(code);
  if (!m) return '';
  return m.type === 'ward' ? (m.cityKana ?? '') + m.kana : m.kana;
}
