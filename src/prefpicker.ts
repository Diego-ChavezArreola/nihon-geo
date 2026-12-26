// Modal for choosing which prefectures to include (grouped by region).
import { h } from './ui';
import { keepFocus } from './focus';
import { db } from './data';
import { icon } from './icons';
import { playClick } from './sound';

export function openPrefPicker(title: string, selected: string[], countFor: (codes: string[]) => string, onDone: (codes: string[]) => void): void {
  const sel = new Set(selected);
  const el = h(`<div class="modal-bg"><div class="modal pref-picker" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="modal-head"><h3>${title}</h3><button class="icon-btn close" aria-label="閉じる">${icon('x')}</button></div>
    <div class="pp-actions"><button class="btn small all">すべて選択</button><button class="btn small none">すべて解除</button><span class="pp-count"></span></div>
    <div class="pp-regions"></div>
    <div class="modal-foot"><button class="btn primary ok">決定 <kbd>enter</kbd></button></div>
  </div></div>`);
  const regions = el.querySelector('.pp-regions') as HTMLElement;
  const render = () => {
    const html = db.regions
      .map(([r, codes]) => {
        const all = codes.every((c) => sel.has(c));
        return `<div class="pp-region"><button class="pp-rname ${all ? 'on' : ''}" aria-pressed="${all}" data-region="${r}">${r}</button>
          <div class="pp-prefs">${codes.map((c) => `<button class="pp-pref ${sel.has(c) ? 'on' : ''}" aria-pressed="${sel.has(c)}" data-code="${c}">${db.prefByCode.get(c)!.name}</button>`).join('')}</div></div>`;
      })
      .join('');
    keepFocus(regions, () => { regions.innerHTML = html; });
    el.querySelector('.pp-count')!.textContent = `${sel.size} 都道府県 · ${countFor([...sel])}`;
    (el.querySelector('.ok') as HTMLButtonElement).disabled = sel.size === 0;
  };
  const opener = document.activeElement as HTMLElement | null;
  const back = !!opener?.matches('button:focus-visible'); // opened from the keyboard: return there
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey, true); if (back) opener!.focus(); };
  const done = () => { if (!sel.size) return; close(); onDone([...sel].sort()); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); }
    else if (e.key === 'Enter') {
      e.stopPropagation();
      if (document.activeElement?.matches('.pref-picker button:not(.ok)')) return; // enter presses the focused button
      e.preventDefault();
      done();
    } else if (e.key === 'Tab') { // stay inside the dialog
      const all = [...el.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0 || (e.shiftKey ? i === 0 : i === all.length - 1)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    }
  };
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === el || t.closest('.close')) return close();
    const pref = t.closest('[data-code]') as HTMLElement | null;
    const reg = t.closest('[data-region]') as HTMLElement | null;
    if (pref) { const c = pref.dataset.code!; sel.has(c) ? sel.delete(c) : sel.add(c); playClick(); render(); }
    else if (reg) {
      const codes = db.regions.find(([r]) => r === reg.dataset.region)![1];
      const all = codes.every((c) => sel.has(c));
      codes.forEach((c) => (all ? sel.delete(c) : sel.add(c)));
      playClick();
      render();
    } else if (t.closest('.all')) { db.prefs.forEach((p) => sel.add(p.code)); playClick(); render(); }
    else if (t.closest('.none')) { sel.clear(); playClick(); render(); }
    else if (t.closest('.ok')) done();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(el);
  render();
  (el.querySelector('.ok') as HTMLButtonElement).focus();
}
