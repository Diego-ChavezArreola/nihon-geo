// Side panel cards: landmark (photos, summary, YouTube) and place (prefecture / municipality:
// photo carousel, flag, facts, Wikipedia summary, landmarks inside).
import { h, esc } from './ui';
import { icon } from './icons';
import { db, flagUrl, wikiImg, type Landmark } from './data';
import { carousel, slidesFromWiki, type Slide } from './carousel';
import { memoPad } from './memo';
import { placeById, sameName, sameReading, type Place } from './colorviews';
import { addons } from './addons';

export const sayBtn = (key: string, kana: string) =>
  `<button class="say" data-say="${esc(key)}" data-kana="${esc(kana)}" title="発音を聞く">${icon('volume')}</button>`;

export interface CardResult { ok: boolean; placeOk?: boolean; readingOk?: boolean | null; typed?: string; strikes?: number }

function resultHtml(r?: CardResult): string {
  if (!r) return '';
  const parts: string[] = [];
  if (r.readingOk !== undefined && r.readingOk !== null) {
    parts.push(`<span class="${r.placeOk ? 'ok' : 'ng'}">場所 ${r.placeOk ? '○' : '×'}</span>`);
    parts.push(`<span class="${r.readingOk ? 'ok' : 'ng'}">読み ${r.readingOk ? '○' : '×'}${!r.readingOk && r.typed ? `（${esc(r.typed)}）` : ''}</span>`);
  }
  if (r.ok && r.strikes) parts.push(`<span class="dim">ミス ${r.strikes} 回</span>`);
  return `<div class="card-result ${r.ok ? 'ok' : 'ng'}"><b>${r.ok ? '正解！' : '不正解'}</b>${parts.join('')}</div>`;
}

/** First gallery photo of a place, for the memo's photo stamp. */
function firstPhoto(key: string, local?: string): string | null {
  const m = db.media[key]?.[0];
  return m ? wikiImg(m, 500) : local ?? null;
}

/** Fills `slot` with a carousel once media.json has loaded (it loads in the background). */
function mountGallery(slot: HTMLElement, key: string, alt: string, fallback: Slide[] = []): void {
  const fill = () => {
    const imgs = db.media[key];
    const slides = imgs?.length ? slidesFromWiki(imgs) : fallback;
    slot.replaceChildren(carousel(slides, alt));
    slot.classList.toggle('empty', !slides.length);
  };
  if (Object.keys(db.media).length || !db.mediaReady) fill();
  else {
    if (fallback.length) slot.replaceChildren(carousel(fallback, alt));
    else slot.classList.add('loading');
    void db.mediaReady.then(() => { slot.classList.remove('loading'); fill(); });
  }
}

export interface CardOpts {
  result?: CardResult;
  /** landmark card in the game: 次へ button at the bottom */
  onNext?: () => void;
  nextLabel?: string;
  /** memo pad: 'open' = shown (学習), 'folded' = behind a button until asked for */
  memo?: 'open' | 'folded';
  /** element placed at the top of the card body (学習 bar) */
  head?: HTMLElement;
  /** ctrl+enter in the memo text (defaults to onNext) */
  onSubmit?: () => void;
  submitLabel?: string;
  /** place card: chips for places with the same name / reading (自由探索; they carry data-place) */
  related?: boolean;
  /** for the add-ons' card sections, by add-on name */
  extra?: Record<string, unknown>;
}

/** YouTube thumbnail that turns into the player when clicked. */
const videoHtml = (v: { id: string; title: string; length: string }, channel: string, small = false) =>
  `<div class="card-video ${small ? 'small' : ''}" data-vid="${v.id}">
    <button class="video-thumb" style="background-image:url(https://i.ytimg.com/vi/${v.id}/${small ? 'mqdefault' : 'hqdefault'}.jpg)">${icon('video')}${small ? '' : '<span>動画を再生</span>'}</button>
    <div class="video-meta">${esc(v.title)}<br><small>${esc(channel)} · ${v.length}</small></div></div>`;
function bindVideos(el: HTMLElement): void {
  el.querySelectorAll<HTMLElement>('.card-video').forEach((v) => v.querySelector('.video-thumb')?.addEventListener('click', () => {
    const id = v.dataset.vid!;
    v.classList.remove('small');
    v.querySelector('.video-thumb')!.replaceWith(h(`<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&hl=ja&cc_lang_pref=ja" title="YouTube" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"></iframe>`));
  }));
}

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

/** Chips for the places that share this one's name or its reading. */
function relatedHtml(code: string): string {
  const me = placeById(code);
  if (!me) return '';
  const pref = (p: Place) => (p.kind === 'pref' ? '' : (db.prefByCode.get(p.pref)?.name ?? '') + '・');
  const chip = (p: Place, mark: boolean) => `<button class="chip rel ${mark ? 'diff' : ''}" data-place="${p.id}">${esc(p.name)}<small>${esc(pref(p) + p.kana)}</small></button>`;
  const cap = (a: string[]) => (a.length > 14 ? a.slice(0, 14).join('') + `<span class="dim">ほか ${a.length - 14}</span>` : a.join(''));
  const names = sameName(me.base).filter((p) => p.id !== code);
  const reads = sameReading(me.baseKana).filter((p) => p.id !== code && p.base !== me.base);
  let out = '';
  if (names.length) out += `<div class="card-sub">同じ名前<span class="dim">（${me.base}）${names.some((p) => p.baseKana !== me.baseKana) ? ' · <b class="diff-note">読みがちがう</b>ものあり' : ''}</span></div><div class="card-chips">${cap(names.map((p) => chip(p, p.baseKana !== me.baseKana)))}</div>`;
  if (reads.length) out += `<div class="card-sub">同じ読み<span class="dim">（${me.baseKana}）· 字がちがう</span></div><div class="card-chips">${cap(reads.map((p) => chip(p, false)))}</div>`;
  return out;
}

export function landmarkCard(lm: Landmark, opts: CardOpts & { onClose?: () => void }): HTMLElement {
  const video = lm.video ? videoHtml(lm.video, lm.video.channel) : '';
  const el = h(`<aside class="info-card">
    ${opts.onClose ? `<button class="card-close" title="閉じる">${icon('x')}</button>` : ''}
    <div class="gallery"></div>
    <div class="card-body">
      ${resultHtml(opts.result)}
      <h2>${esc(lm.name)} ${sayBtn('lm:' + lm.id, lm.kana)}</h2>
      <div class="card-kana">${esc(lm.kana)}</div>
      <div class="card-place">${icon('pin')}${esc(lm.place)}</div>
      <div class="memo-slot"></div>
      <p class="card-summary">${esc(lm.summary)}</p>
      <a class="card-link" href="${lm.wikiUrl}" target="_blank" rel="noopener">${icon('external')}Wikipedia で続きを読む</a>
      <div class="x-slot"></div>
      ${video}
      ${opts.onNext ? `<button class="btn primary card-next">${opts.nextLabel ?? '次へ'} <kbd>enter</kbd></button>` : ''}
    </div>
  </aside>`);
  const local: Slide[] = lm.image ? [{ src: lm.image, credit: `https://ja.wikipedia.org/wiki/File:${encodeURIComponent(lm.imageName ?? '')}` }] : [];
  mountGallery(el.querySelector('.gallery') as HTMLElement, 'lm:' + lm.id, lm.name, local);
  const slot = el.querySelector('.memo-slot')!;
  if (opts.memo) slot.replaceWith(memoPad({ key: 'lm:' + lm.id, text: lm.name, photo: firstPhoto('lm:' + lm.id, lm.image ? lm.image : undefined), collapsed: opts.memo === 'folded', onSubmit: opts.onSubmit ?? opts.onNext, submitLabel: opts.submitLabel }));
  else slot.remove();
  if (opts.head) el.querySelector('.card-body')!.prepend(opts.head);
  addonSections(el, { lm: lm.id }, opts);
  bindVideos(el);
  el.querySelector('.card-next')?.addEventListener('click', () => opts.onNext?.());
  el.querySelector('.card-close')?.addEventListener('click', () => opts.onClose?.());
  return el;
}

const TYPE_LABEL: Record<string, string> = { city: '市', ward: '区（政令指定都市）', special: '特別区', town: '町', village: '村', designated: '政令指定都市' };

export function placeCard(code: string, onClose: () => void, opts: CardOpts = {}): HTMLElement {
  const isPref = code.length === 2;
  const p = isPref ? db.prefByCode.get(code)! : null;
  const m = isPref ? null : db.muniByCode.get(code)!;
  const pref = db.prefByCode.get(isPref ? code : m!.pref)!;
  const name = isPref ? p!.name : m!.display;
  const kana = isPref ? p!.kana : m!.type === 'ward' ? `${m!.cityKana}${m!.kana}` : m!.kana;
  const wiki = db.wiki[code];
  const flag = flagUrl(code);
  const rows: [string, string][] = [];
  if (isPref) {
    rows.push(['地方', p!.region]);
    rows.push(['市区町村数', String(db.munis.filter((x) => x.pref === code && x.type !== 'ward' && !x.nt).length + db.designated.filter((d) => d.pref === code).length)]);
  } else {
    rows.push(['都道府県', pref.name]);
    rows.push(['種別', TYPE_LABEL[m!.type] ?? '']);
    if (m!.sub) rows.push(['振興局', m!.sub]);
    if (m!.gun) rows.push(['郡', m!.gun]);
    if (m!.type === 'designated') rows.push(['区の数', String(m!.wards?.length ?? 0)]);
  }
  const lms = db.landmarks.filter((l) => (isPref ? l.pref === code : l.muni === code || (m?.type === 'designated' && m.wards?.includes(l.muni))));
  const site = db.sites[code];
  const vids = isPref ? db.videos[code] ?? [] : [];
  const el = h(`<aside class="info-card place">
    <button class="card-close" title="閉じる">${icon('x')}</button>
    <div class="gallery"></div>
    <div class="card-body">
      ${resultHtml(opts.result)}
      <div class="card-title">
        ${flag ? `<img class="card-flag" src="${flag}" alt="${esc(name)}の旗" title="${esc(name)}の旗">` : ''}
        <div><h2>${esc(name)} ${sayBtn(code, kana)}</h2><div class="card-kana">${esc(kana)}</div></div>
      </div>
      <div class="memo-slot"></div>
      <table class="card-table">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      ${wiki ? `<p class="card-summary">${esc(wiki.s)}</p>` : ''}
      <div class="card-links">
        ${wiki ? `<a class="card-link" href="https://ja.wikipedia.org/wiki/${encodeURIComponent(wiki.t)}" target="_blank" rel="noopener">${icon('external')}Wikipedia で続きを読む</a>` : ''}
        ${site ? `<a class="card-link site" href="${esc(site)}" target="_blank" rel="noopener" title="${esc(site)}">${icon('globe')}公式サイト<small>${esc(host(site))}</small></a>` : ''}
      </div>
      <div class="x-slot"></div>
      ${lms.length ? `<div class="card-sub">ランドマーク</div><div class="card-chips">${lms.map((l) => `<button class="chip" data-lm="${l.id}">${icon('pin')}${esc(l.name)}</button>`).join('')}</div>` : ''}
      ${vids.length ? `<div class="card-sub">${icon('video')}スーツ旅行で見る</div><div class="card-videos">${vids.map((v, i) => videoHtml(v, 'スーツ 旅行 / Suit Travel', i > 0)).join('')}</div>` : ''}
      ${opts.related ? relatedHtml(code) : ''}
    </div>
  </aside>`);
  mountGallery(el.querySelector('.gallery') as HTMLElement, code, name);
  addonSections(el, { code }, opts);
  el.querySelector('.card-flag')?.addEventListener('click', (e) => (e.currentTarget as HTMLElement).classList.toggle('big'));
  el.querySelector('.card-close')?.addEventListener('click', onClose);
  bindVideos(el);
  const slot = el.querySelector('.memo-slot')!;
  if (opts.memo) slot.replaceWith(memoPad({ key: code, text: name, shape: code, flag, photo: firstPhoto(code), collapsed: opts.memo === 'folded', onSubmit: opts.onSubmit, submitLabel: opts.submitLabel }));
  else slot.remove();
  if (opts.head) el.querySelector('.card-body')!.prepend(opts.head);
  return el;
}

// ---------------------------------------------------------------- map layers: stations, lines, mountains, volcanoes
export interface LayerCardData {
  /** wiki.json key (also the gallery / memo key, prefixed ly:) */
  key: string;
  name: string;
  kana?: string;
  /** small line under the name: 山 · 都道府県の最高地点 · 常時観測火山 · 新幹線の駅 … */
  kind: string;
  rows: [string, string][];
  wiki?: { t: string; s?: string; m?: { p: string; w: number; h: number; c?: string }[] };
  /** chips at the bottom (stations of a line, lines at a station): label + what clicking opens */
  chips?: { title: string; items: { label: string; key: string; color?: string }[] };
  credit: string;
}
export function layerCard(d: LayerCardData, onClose: () => void, onChip: (key: string) => void): HTMLElement {
  const el = h(`<aside class="info-card place layer-card">
    <button class="card-close" title="閉じる">${icon('x')}</button>
    <div class="gallery"></div>
    <div class="card-body">
      <div class="card-kind">${esc(d.kind)}</div>
      <h2>${esc(d.name)} ${d.kana ? sayBtn('ly:' + d.key, d.kana) : ''}</h2>
      ${d.kana ? `<div class="card-kana">${esc(d.kana)}</div>` : ''}
      ${d.rows.length ? `<table class="card-table">${d.rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}
      ${d.wiki?.s ? `<p class="card-summary">${esc(d.wiki.s)}</p>` : ''}
      ${d.wiki ? `<div class="card-links"><a class="card-link" href="https://ja.wikipedia.org/wiki/${encodeURIComponent(d.wiki.t)}" target="_blank" rel="noopener">${icon('external')}Wikipedia で続きを読む</a></div>` : ''}
      ${d.chips?.items.length ? `<div class="card-sub">${esc(d.chips.title)}</div><div class="card-chips">${d.chips.items.map((c) => `<button class="chip ${c.color ? 'line' : ''}" data-ly="${esc(c.key)}"${c.color ? ` style="--lc:${c.color}"` : ''}>${esc(c.label)}</button>`).join('')}</div>` : ''}
      <div class="card-credit">${esc(d.credit)}${d.wiki ? '・解説と写真: Wikipedia' : ''}</div>
    </div>
  </aside>`);
  mountGallery(el.querySelector('.gallery') as HTMLElement, 'ly:' + d.key, d.name, d.wiki?.m?.length ? slidesFromWiki(d.wiki.m) : []);
  el.querySelector('.card-close')!.addEventListener('click', onClose);
  el.querySelectorAll<HTMLElement>('[data-ly]').forEach((b) => b.addEventListener('click', () => onChip(b.dataset.ly!)));
  return el;
}

/** Each add-on's section, where the card keeps a slot for them. */
function addonSections(card: HTMLElement, key: { code?: string; lm?: string }, opts: CardOpts): void {
  const slot = card.querySelector('.x-slot') as HTMLElement;
  for (const a of addons) {
    if (!a.card) continue;
    const s = document.createElement('div');
    slot.before(s);
    a.card(s, key, opts.extra?.[a.name]);
  }
  slot.remove();
}
