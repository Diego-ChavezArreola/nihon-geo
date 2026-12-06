// Add-ons: optional extras that live outside this repository, in addons/<name>/index.ts.
// Only the dev server loads them (loadAddons); a build never contains any. An add-on registers its own screens and
// icons, then calls addAddon() to plug into the hooks below.
import type { MapView } from './map';
import type { ColorResult } from './colorviews';
import type { Category } from './config';

/** A quiz mode that shows a picture of the place instead of its name (like 旗). */
export interface PictureMode {
  id: string;
  /** mode button (html) */
  label: string;
  /** short name, for the result screen */
  short: string;
  /** the question line in the game */
  question: string;
  /** explanation under the mode buttons */
  hint(cat: Category): string;
  /** shown when there is nothing to ask */
  missing: string;
  /** its pictures are loaded (until then the mode isn't offered) */
  ready(): boolean;
  has(code: string): boolean;
  /** a picture of the place (may differ each call), or null */
  picture(code: string): string | null;
}

/** What 自由探索 offers an add-on. */
export interface ExploreHost {
  map: MapView;
  layer(): 'pref' | 'muni' | 'lm';
  setLayer(l: 'pref' | 'muni'): void;
  /** the map regions for a place code on the current layer */
  mapIds(code: string): string[];
  goPlace(id: string): void;
  view(): string;
  /** ids of the picked 色分け legend entry, if one is picked */
  picked(): string[] | null;
  layerOn(id: string): boolean;
  /** apply the colours (and the add-ons' overlays) again */
  refresh(): void;
  /** reset the highlights to what the screen itself shows */
  resetHighlights(): void;
  /** a legend box of the add-on's own, hidden until it shows it */
  panel: HTMLElement;
}
export interface SearchHit { name: string; kana: string; sub: string; icon: string; pick(): void }
export interface ExploreAddon {
  /** extra lines for the map tooltip, whatever the 色分け */
  tipPrefix?(id: string): string;
  /** the tooltip line for one of the add-on's own 色分け views (null: not one of them) */
  tooltip?(id: string, view: string): string | null;
  /** source line under the 色分け legend */
  source?(view: string): string;
  credit?(layer: string): string;
  layerLegend?(layer: string): string;
  /** colours that go over any 色分け while the add-on shows something of its own */
  tints?(): Map<string, string> | null;
  hidesLegend?(): boolean;
  highlights?(): string[] | null;
  /** after colours / layers / a legend pick changed */
  overlay?(): void;
  search?(q: string, kana: string): SearchHit[];
  /** the screen was opened with this argument */
  open?(arg: unknown): void;
  /** handed to the add-on's card section */
  card?: unknown;
}

export interface Addon {
  name: string;
  nav?: { go: string; title: string; icon: string }[];
  /** once the core data is in */
  start?(): void;
  /** a section on place / landmark cards */
  card?(slot: HTMLElement, key: { code?: string; lm?: string }, extra: unknown): void;
  pictureModes?: PictureMode[];
  /** 色分け views (before 自分で塗る) and 地図 layers */
  views?: [string, string][];
  colors?(view: string, layer: 'pref' | 'muni' | 'lm', ids: string[]): ColorResult | null;
  layers?: [string, string][];
  explore?(host: ExploreHost): ExploreAddon;
}

export const addons: Addon[] = [];
export function addAddon(a: Addon): void { addons.push(a); }

export const pictureMode = (id: string): PictureMode | undefined =>
  addons.flatMap((a) => a.pictureModes ?? []).find((m) => m.id === id);

/** Load every add-on there is (dev server only). */
export async function loadAddons(): Promise<void> {
  if (!import.meta.env.DEV) return;
  for (const load of Object.values(import.meta.glob('/addons/*/index.ts'))) {
    try { await load(); } catch (e) { console.warn('add-on', e); }
  }
}
