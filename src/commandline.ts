// Monkeytype-style command line (Esc / Ctrl+Shift+P).
import { h, esc, go, currentScreen } from './ui';
import { icon } from './icons';
import { config, setConfig } from './config';
import { THEME_NAMES, THEMES, themeInk, setTheme, previewTheme, clearPreview, randomTheme, FONTS, applyFont } from './theme';
import { CLICK_SOUNDS, ERROR_SOUNDS, playClick, playWrong, playCorrect, preloadSounds } from './sound';

interface Cmd {
  label: string;
  icon?: string;
  sub?: () => { title: string; items: Cmd[] };
  run?: () => void;
  hover?: () => void;
  active?: boolean;
  swatch?: string[];
  keep?: boolean; // keep open after run
}

let overlay: HTMLElement | null = null;

export function isCommandLineOpen(): boolean {
  return !!overlay;
}

function themeList(): { title: string; items: Cmd[] } {
  const fav = new Set(config.favThemes);
  const names = [...THEME_NAMES].sort((a, b) => Number(fav.has(b)) - Number(fav.has(a)));
  return {
    title: 'テーマ',
    items: names.map((n) => ({
      label: n.replace(/_/g, ' '),
      active: config.theme === n,
      swatch: [THEMES[n][0], THEMES[n][1], themeInk(n)],
      hover: () => previewTheme(n),
      run: () => setTheme(n),
    })),
  };
}

function soundList(): { title: string; items: Cmd[] } {
  return {
    title: 'クリック音',
    items: [{ label: 'オフ', active: config.clickSound === 'off', run: () => setConfig('clickSound', 'off') },
      ...Object.entries(CLICK_SOUNDS).map(([k, v]) => ({
        label: v.name,
        active: config.clickSound === k,
        hover: () => { preloadSoundsFor(k); playClick(k); },
        run: () => { setConfig('clickSound', k); preloadSounds(); },
      }))],
  };
}
function preloadSoundsFor(k: string) { const prev = config.clickSound; config.clickSound = k; preloadSounds(); config.clickSound = prev; }

function errorList(): { title: string; items: Cmd[] } {
  return {
    title: 'エラー音',
    items: [{ label: 'オフ（シンセ）', active: config.errorSound === 'off', run: () => setConfig('errorSound', 'off') },
      ...Object.entries(ERROR_SOUNDS).map(([k, v]) => ({
        label: v,
        active: config.errorSound === k,
        hover: () => { const p = config.errorSound; config.errorSound = k; preloadSounds(); playWrong(); config.errorSound = p; },
        run: () => { setConfig('errorSound', k); preloadSounds(); },
      }))],
  };
}

function rootList(): { title: string; items: Cmd[] } {
  const scr = currentScreen();
  const items: Cmd[] = [];
  if (scr?.restart) items.push({ label: 'リスタート', icon: 'restart', run: () => scr.restart!() });
  items.push(
    { label: 'テーマを変更…', icon: 'palette', sub: themeList },
    { label: 'ランダムテーマ', icon: 'palette', run: randomTheme },
    { label: 'フォント…', icon: 'type', sub: () => ({ title: 'フォント', items: FONTS.map((f) => ({ label: f, active: config.font === f, hover: () => applyFont(f), run: () => { setConfig('font', f); applyFont(f); } })) }) },
    { label: 'クリック音…', icon: 'volume', sub: soundList },
    { label: 'エラー音…', icon: 'volume', sub: errorList },
    { label: '正解音…', icon: 'volume', sub: () => ({ title: '正解音', items: (['chime', 'bell', 'off'] as const).map((v) => ({ label: v === 'off' ? 'オフ' : v, active: config.correctSound === v, hover: () => { const p = config.correctSound; config.correctSound = v; playCorrect(3); config.correctSound = p; }, run: () => setConfig('correctSound', v) })) }) },
    { label: '音量…', icon: 'volume', sub: () => ({ title: '音量', items: [0, 0.1, 0.25, 0.5, 0.75, 1].map((v) => ({ label: `${Math.round(v * 100)}%`, active: config.volume === v, run: () => { setConfig('volume', v); playClick(); } })) }) },
    { label: '正誤の色…', icon: 'palette', sub: () => ({ title: '正誤の色', items: [{ label: 'クラシック（緑 / 赤）', active: config.colorMode === 'classic', run: () => { setConfig('colorMode', 'classic'); document.documentElement.dataset.colors = 'classic'; } }, { label: 'テーマの色', active: config.colorMode === 'theme', run: () => { setConfig('colorMode', 'theme'); document.documentElement.dataset.colors = 'theme'; } }] }) },
    { label: '読み方の判定…', icon: 'keyboard', sub: () => ({ title: '読み方の判定', items: [{ label: 'ゆるい（「市・町・村・県」は省略可）', active: !config.strictSuffix, run: () => setConfig('strictSuffix', false) }, { label: '厳密（「し・ちょう・むら」まで入力）', active: config.strictSuffix, run: () => setConfig('strictSuffix', true) }] }) },
    { label: '発音の自動再生…', icon: 'volume', sub: () => ({ title: '発音の自動再生', items: [{ label: 'オン', active: config.autoSpeak, run: () => setConfig('autoSpeak', true) }, { label: 'オフ', active: !config.autoSpeak, run: () => setConfig('autoSpeak', false) }] }) },
    { label: 'ミスできる回数…', icon: 'x', sub: () => ({ title: 'ミスできる回数', items: [1, 3, 5].map((n) => ({ label: n === 1 ? '1 回（すぐ答えを表示）' : `${n} 回`, active: config.strikes === n, run: () => setConfig('strikes', n) })) }) },
    { label: 'ホーム', icon: 'home', run: () => go('home') },
    { label: '自由探索', icon: 'compass', run: () => go('explore') },
    { label: '設定', icon: 'settings', run: () => go('settings') },
    { label: 'このアプリについて', icon: 'info', run: () => go('about') },
  );
  return { title: 'コマンド', items };
}

export function openCommandLine(start: 'root' | 'theme' = 'root'): void {
  if (overlay) return;
  const stack: (() => { title: string; items: Cmd[] })[] = [start === 'theme' ? themeList : rootList];
  overlay = h(`<div id="commandline"><div class="cl-box">
    <div class="cl-head">${icon('terminal')}<input class="cl-input" spellcheck="false" autocomplete="off"></div>
    <div class="cl-list"></div></div></div>`);
  document.body.append(overlay);
  const input = overlay.querySelector('.cl-input') as HTMLInputElement;
  const listEl = overlay.querySelector('.cl-list') as HTMLElement;
  let shown: Cmd[] = [];
  let idx = 0;

  const render = () => {
    const { title, items } = stack[stack.length - 1]();
    input.placeholder = `${title}を検索…`;
    const q = input.value.trim().toLowerCase();
    shown = items.filter((c) => !q || c.label.toLowerCase().includes(q));
    if (idx >= shown.length) idx = Math.max(0, shown.length - 1);
    listEl.innerHTML = shown
      .map((c, i) => `<div class="cl-item ${i === idx ? 'sel' : ''} ${c.active ? 'active' : ''}" data-i="${i}">
        <span class="cl-check">${c.active ? icon('check') : ''}</span>
        ${c.icon ? icon(c.icon) : ''}<span class="cl-label">${esc(c.label)}</span>
        ${c.swatch ? `<span class="cl-swatch" style="background:${c.swatch[0]}"><i style="background:${c.swatch[1]}"></i><i style="background:${c.swatch[2]}"></i></span>` : ''}
      </div>`)
      .join('');
    listEl.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const hoverSel = () => shown[idx]?.hover?.();
  const exec = (c: Cmd | undefined) => {
    if (!c) return;
    if (c.sub) {
      stack.push(c.sub);
      input.value = '';
      idx = Math.max(0, c.sub().items.findIndex((x) => x.active));
      render();
      hoverSel();
      return;
    }
    c.run?.();
    playClick();
    close(true);
  };
  const close = (keepChoice = false) => {
    if (!keepChoice) { clearPreview(); applyFont(); }
    overlay?.remove();
    overlay = null;
  };

  input.addEventListener('input', () => { idx = 0; render(); hoverSel(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) { idx = (idx + 1) % Math.max(1, shown.length); render(); hoverSel(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) { idx = (idx - 1 + shown.length) % Math.max(1, shown.length); render(); hoverSel(); e.preventDefault(); }
    else if (e.key === 'Enter') { exec(shown[idx]); e.preventDefault(); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (stack.length > 1) { stack.pop(); input.value = ''; idx = 0; clearPreview(); applyFont(); render(); }
      else close();
    } else if (e.key === 'Backspace' && !input.value && stack.length > 1) { stack.pop(); idx = 0; clearPreview(); render(); }
  });
  listEl.addEventListener('mousemove', (e) => {
    const it = (e.target as Element).closest('.cl-item') as HTMLElement | null;
    if (!it) return;
    const i = Number(it.dataset.i);
    if (i !== idx) { idx = i; listEl.querySelectorAll('.cl-item').forEach((x, j) => x.classList.toggle('sel', j === i)); hoverSel(); }
  });
  listEl.addEventListener('click', (e) => {
    const it = (e.target as Element).closest('.cl-item') as HTMLElement | null;
    if (it) exec(shown[Number(it.dataset.i)]);
  });
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  render();
  if (start === 'theme') { idx = Math.max(0, shown.findIndex((c) => c.active)); render(); }
  input.focus();
}
