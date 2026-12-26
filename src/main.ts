import { version } from '../package.json'; // the footer's version (bump it in package.json)
import '@fontsource/lexend-deca/300.css';
import '@fontsource/lexend-deca/400.css';
import '@fontsource/lexend-deca/600.css';
import '@fontsource/roboto-mono/400.css';
import '@fontsource/roboto-mono/500.css';
import '@fontsource/zen-kaku-gothic-new/400.css';
import '@fontsource/zen-kaku-gothic-new/500.css';
import '@fontsource/zen-kaku-gothic-new/700.css';
import '@fontsource/m-plus-rounded-1c/400.css';
import '@fontsource/m-plus-rounded-1c/500.css';
import '@fontsource/m-plus-rounded-1c/700.css';
import '@fontsource/noto-sans-jp/400.css';
import '@fontsource/noto-sans-jp/500.css';
import '@fontsource/noto-sans-jp/700.css';
import '@fontsource/zen-maru-gothic/400.css';
import '@fontsource/zen-maru-gothic/500.css';
import '@fontsource/zen-maru-gothic/700.css';
import '@fontsource/dotgothic16/400.css';
import './style.css';

import { h, go, registerScreen, setMain, currentScreen } from './ui';
import { tabRestarts, pressesFocused } from './focus';
import { icon } from './icons';
import { config } from './config';
import { applyTheme, applyFont, themeReady } from './theme';
import { themeNotice } from './notice';
import { loadCore } from './data';
import { addons, loadAddons } from './addons';
import { prewarmMaps } from './map';
import { initMemos } from './memo';
import { initBackup } from './backup';
import { openCommandLine, isCommandLineOpen } from './commandline';
import { preloadSounds, playClick } from './sound';
import { speak } from './voice';
import { homeScreen } from './screens/home';
import { playScreen } from './screens/play';
import { resultScreen } from './screens/result';
import { exploreScreen } from './screens/explore';
import { settingsScreen } from './screens/settings';
import { aboutScreen } from './screens/about';
import { leadersScreen } from './screens/leaders';
import { openAccount } from './account';
import { onAuth, displayName, onlineEnabled } from './online';

applyTheme();
applyFont();
document.documentElement.dataset.colors = config.colorMode;

const app = document.getElementById('app')!;
const loader = document.getElementById('loader')!;
const fill = loader.querySelector('.loader-fill') as HTMLElement;

function shell(): void {
  const header = h(`<header id="top">
    <button class="logo" data-go="home"><span class="logo-top">にほん see</span><span class="logo-text">日本<span>geo</span><sup class="beta">beta</sup></span></button>
    <nav id="nav">
      <button class="nav-btn" data-go="home" title="ホーム">${icon('map')}</button>
      <button class="nav-btn" data-go="explore" title="自由探索">${icon('compass')}</button>
      ${addons.flatMap((a) => a.nav ?? []).map((n) => `<button class="nav-btn" data-go="${n.go}" title="${n.title}">${icon(n.icon)}</button>`).join('')}
      <button class="nav-btn" data-go="leaders" title="ランキング">${icon('trophy')}</button>
      <button class="nav-btn" data-go="about" title="このアプリについて">${icon('info')}</button>
      <button class="nav-btn" data-go="settings" title="設定">${icon('settings')}</button>
      <button class="nav-btn acc-btn" title="アカウント">${icon('user')}<span class="acc-label"></span></button>
    </nav>
  </header>`);
  const main = h('<main id="main"></main>');
  const footer = h(`<footer id="footer">
    <div class="keys"><span><kbd>tab</kbd> リスタート</span><span><kbd>esc</kbd> または <kbd>ctrl</kbd>+<kbd>shift</kbd>+<kbd>p</kbd> コマンドライン</span></div>
    <div class="right">
      <a href="https://github.com/monkeytypegame/monkeytype" target="_blank" rel="noopener" class="credit">inspired by monkeytype</a>
      <button class="theme-btn-footer">${icon('palette')}<span class="theme-name">${config.theme.replace(/_/g, ' ')}</span></button>
      <span class="version">v${version.split('.').slice(0, 2).join('.')}</span>
    </div>
  </footer>`);
  app.append(header, main, footer);
  setMain(main);
  header.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-go]') as HTMLElement | null;
    if (b) { playClick(); void go(b.dataset.go!); }
  });
  footer.querySelector('.theme-btn-footer')!.addEventListener('click', () => openCommandLine('theme'));
}

registerScreen('home', homeScreen);
registerScreen('play', playScreen);
registerScreen('result', resultScreen);
registerScreen('explore', exploreScreen);
registerScreen('settings', settingsScreen);
registerScreen('about', aboutScreen);
registerScreen('leaders', leadersScreen);
document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('.acc-btn')) openAccount(); });
if (onlineEnabled()) onAuth((u) => { const l = document.querySelector('.acc-label'); if (l) l.textContent = u ? displayName(u) : ''; });

document.addEventListener('keydown', (e) => {
  if (isCommandLineOpen() || document.querySelector('.modal-bg, .memo-portal')) return; // the big memo handles its own keys (esc closes it)
  const ctrlP = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p';
  if (e.key === 'Escape' || ctrlP) {
    e.preventDefault();
    openCommandLine();
    return;
  }
  const target = e.target as HTMLElement;
  const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
  const scr = currentScreen();
  if (typing && scr?.name !== 'explore' && scr?.name !== 'settings') return;
  if (pressesFocused(e.key, document.activeElement?.tagName, scr?.name)) return; // the browser clicks it
  const handled = scr?.onKey?.(e);
  if (handled === true && !typing) e.preventDefault();
  else if (e.key === 'Tab' && !typing && tabRestarts(scr?.name)) e.preventDefault();
});

// any [data-say] button plays a pronunciation
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('[data-say]') as HTMLElement | null;
  if (b) { e.stopPropagation(); speak(b.dataset.say!, b.dataset.kana ?? ''); }
}, true);

// mouse-clicked buttons shouldn't keep focus (Enter/Space would re-trigger them)
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b && e.detail > 0) b.blur();
});

// first interaction unlocks audio
window.addEventListener('pointerdown', () => preloadSounds(), { once: true });
window.addEventListener('keydown', () => preloadSounds(), { once: true });

const looks = themeReady();
loadCore((f) => (fill.style.width = `${Math.round(f * 100)}%`))
  .then(loadAddons)
  .then(() => looks)
  .then(() => {
    shell();
    loader.classList.add('done');
    window.setTimeout(() => loader.remove(), 400);
    void go('home');
    themeNotice();
    for (const a of addons) a.start?.();
    void initMemos();
    initBackup();
    // triangulate the overview map in background workers while the home screen is up
    window.setTimeout(prewarmMaps, 300);
  })
  .catch((err) => {
    loader.querySelector('.loader-text')!.textContent = 'データの読み込みに失敗しました：' + err.message;
  });
