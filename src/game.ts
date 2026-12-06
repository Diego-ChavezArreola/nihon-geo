// Game engine: builds question items, queues them, checks answers, keeps score.
import { db, flagUrl } from './data';
import { normalizeReading } from './kana';
import { config, type Category, type Mode, type Difficulty } from './config';
import type { RegionDef } from './map';
import { pictureMode } from './addons';

export interface GameSettings {
  category: Category;
  mode: Mode;
  difficulty: Difficulty;
  count: number; // 0 = all
  prefs: string[]; // muni / landmark filter
  wards: 'city' | 'ward';
  northern: boolean;
  only?: string[]; // review: restrict questions to these ids
}

export interface Item {
  id: string;
  name: string;
  hint?: string;
  facts?: string;
  kana: string;
  accept: string[];
  strict: string[];
  pref: string;
  flag?: string;
}

export interface Answer {
  item: Item;
  ok: boolean;
  placeOk: boolean;
  readingOk: boolean | null;
  clicked: string | null;
  typed: string;
  ms: number;
  skipped: boolean;
  strikes: number;
  /** wrong places clicked on the way (strikes, then the final click if it was wrong) */
  tries: string[];
}

// Same-name municipalities inside one prefecture (北海道の泊村 ×2): extra facts to tell them apart.
const FACTS: Record<string, string> = {
  '01403': '積丹半島の付け根にある村。北海道で唯一の原子力発電所（泊発電所）がある。',
  '01696': '北方領土・国後島の西半分を占める村。現在、日本の施政権は及んでいない。',
};

const uniq = (a: string[]) => [...new Set(a.filter(Boolean).map(normalizeReading))];

export function prefItems(): Item[] {
  return db.prefs.map((p) => ({
    id: p.code, name: p.name, kana: p.kana, pref: p.code, flag: flagUrl(p.code) ?? undefined,
    strict: uniq([p.kana]), accept: uniq([p.kana, p.baseKana]),
  }));
}

export function muniItems(regions: RegionDef[]): Item[] {
  const items: Item[] = [];
  for (const r of regions) {
    const m = db.muniByCode.get(r.id);
    if (!m) continue;
    if (m.type === 'ward') {
      const ck = m.cityKana ?? '';
      items.push({
        id: m.code, name: m.display, kana: ck + m.kana, pref: m.pref, flag: flagUrl(m.code) ?? undefined,
        strict: uniq([ck + m.kana, m.kana]),
        accept: uniq([ck + m.kana, m.kana, ck + m.baseKana, m.baseKana]),
      });
    } else {
      items.push({
        id: m.code, name: m.display, kana: m.kana, pref: m.pref, flag: flagUrl(m.code) ?? undefined,
        strict: uniq([m.kana]), accept: uniq([m.kana, m.baseKana]),
      });
    }
  }
  // disambiguate duplicate names inside the pool
  const byName = new Map<string, Item[]>();
  for (const it of items) byName.set(it.name, [...(byName.get(it.name) ?? []), it]);
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const it of group) {
      const samePref = group.filter((g) => g.pref === it.pref);
      if (samePref.length > 1) {
        const m = db.muniByCode.get(it.id)!;
        it.hint = `${db.prefByCode.get(it.pref)!.name}・${m.gun ?? m.sub ?? ''}`;
        it.facts = FACTS[it.id] ?? maskedSummary(it.id, it.name);
      } else {
        it.hint = db.prefByCode.get(it.pref)!.name;
      }
    }
  }
  return items;
}

function maskedSummary(code: string, name: string): string {
  const s = db.wiki[code]?.s ?? '';
  return s.replace(/（[^）]*）/, '').split(name).join('〇〇').slice(0, 90);
}

export function landmarkItems(prefs: string[]): Item[] {
  const set = new Set(prefs);
  return db.landmarks
    .filter((l) => !set.size || set.has(l.pref))
    .map((l) => ({
      id: l.id, name: l.name, kana: l.kana, pref: l.pref,
      strict: uniq([l.kana, ...l.alt]), accept: uniq([l.kana, ...l.alt]),
    }));
}

export function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Game {
  readonly queue: Item[];
  readonly answers: Answer[] = [];
  readonly answered = new Set<string>();
  index = 0;
  combo = 0;
  strikes = 0; // wrong tries on the current question
  maxCombo = 0;
  startedAt = 0;
  endedAt = 0;
  private qStart = 0;
  private tries: string[] = [];

  readonly pool: Item[];
  readonly settings: GameSettings;

  constructor(pool: Item[], settings: GameSettings) {
    this.pool = pool;
    this.settings = settings;
    let q = settings.only ? pool.filter((i) => settings.only!.includes(i.id)) : [...pool];
    if (settings.mode === 'flag') q = q.filter((i) => i.flag);
    // an add-on's picture mode: its picture of the place (it may pick a different one each game), shown like a flag
    const pm = pictureMode(settings.mode);
    if (pm) { for (const i of pool) i.flag = pm.picture(i.id) ?? undefined; q = q.filter((i) => i.flag); }
    q = shuffle(q);
    if (!settings.only && settings.count > 0) q = q.slice(0, settings.count);
    this.queue = q;
  }

  get total(): number { return this.queue.length; }
  get current(): Item | undefined { return this.queue[this.index]; }
  get done(): boolean { return this.index >= this.queue.length; }
  get correct(): number { return this.answers.filter((a) => a.ok).length; }
  get firstTry(): number { return this.answers.filter((a) => a.ok && a.strikes === 0).length; }

  /** A wrong try that doesn't end the question yet. Returns the strike count so far. */
  strike(clicked?: string | null): number {
    if (clicked) this.tries.push(clicked);
    this.strikes++;
    this.combo = 0;
    return this.strikes;
  }
  get accuracy(): number { return this.answers.length ? this.correct / this.answers.length : 1; }
  get elapsed(): number { return this.startedAt ? (this.endedAt || performance.now()) - this.startedAt : 0; }

  begin(): void {
    if (!this.startedAt) this.startedAt = performance.now();
    this.qStart = performance.now();
  }

  checkReading(item: Item, typed: string): boolean {
    const t = normalizeReading(typed);
    return (config.strictSuffix ? item.strict : item.accept).includes(t);
  }

  answer(clicked: string | null, typed = '', skipped = false): Answer {
    const item = this.current!;
    const placeOk = !skipped && clicked === item.id;
    const readingOk = this.settings.mode === 'reading' || this.settings.mode === 'yomi' ? !skipped && this.checkReading(item, typed) : null;
    const ok = placeOk && readingOk !== false;
    const tries = [...new Set([...this.tries, ...(clicked && clicked !== item.id ? [clicked] : [])])];
    const a: Answer = { item, ok, placeOk, readingOk, clicked, typed, ms: performance.now() - this.qStart, skipped, strikes: this.strikes, tries };
    this.tries = [];
    this.answers.push(a);
    this.answered.add(item.id);
    this.combo = ok && this.strikes === 0 ? this.combo + 1 : 0;
    this.strikes = 0;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.index++;
    if (this.done) this.endedAt = performance.now();
    return a;
  }

  key(): string {
    const s = this.settings;
    const scope = s.category === 'pref' ? '' : [...s.prefs].sort().join(',') || 'all';
    return [s.category, s.mode, s.difficulty, s.count || 'all', scope, s.category === 'muni' ? s.wards + (s.northern ? '+nt' : '') : ''].join('|');
  }
}
