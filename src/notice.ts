// A small note on the home screen after an update, until it is clicked or closed (then never again in this browser).
import { h, go } from './ui';
import { icon } from './icons';
import { playClick } from './sound';

const KEY = 'nihongeo-notice', ID = 'theme-colors';

/** "The themes have new colours": a click opens the setting that brings the old ones back. */
export function themeNotice(): void {
  if (localStorage.getItem(KEY) === ID) return;
  const el = h(`<div class="notice" role="status">
    <button class="notice-go">${icon('palette')}<span><b>テーマの色を新しくしました</b><small>設定でいつでも前の色に戻せます</small></span>${icon('arrow')}</button>
    <button class="notice-x" title="閉じる" aria-label="閉じる">${icon('x')}</button>
  </div>`);
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    localStorage.setItem(KEY, ID);
    el.remove();
    playClick();
    if (b.classList.contains('notice-go')) void go('settings', { row: 'themeLook' });
  });
  document.body.append(el);
}
