// Tiny UI helpers + screen router.
import { icon } from './icons';

export function h<T extends HTMLElement = HTMLElement>(html: string): T {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as T;
}

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface Screen {
  el: HTMLElement;
  name: string;
  onKey?(e: KeyboardEvent): boolean | void;
  destroy?(): void;
  restart?(): void;
}

type Factory = (arg?: unknown) => Screen;
const factories = new Map<string, Factory>();
let current: Screen | null = null;
let main: HTMLElement;
let busy = false;

export function registerScreen(name: string, f: Factory): void {
  factories.set(name, f);
}
export function setMain(el: HTMLElement): void {
  main = el;
}
export function currentScreen(): Screen | null {
  return current;
}

export async function go(name: string, arg?: unknown): Promise<void> {
  if (busy) return;
  busy = true;
  const f = factories.get(name)!;
  if (current) {
    current.el.classList.add('leaving');
    await new Promise((r) => setTimeout(r, 120));
    current.destroy?.();
    current.el.remove();
  }
  const s = f(arg);
  current = s;
  document.body.dataset.screen = name;
  s.el.classList.add('screen', 'entering');
  main.append(s.el);
  void s.el.offsetWidth;
  window.setTimeout(() => s.el.classList.remove('entering'), 20);
  document.querySelectorAll<HTMLElement>('#nav [data-go]').forEach((b) => {
    const here = b.dataset.go === name;
    b.classList.toggle('active', here);
    if (here) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  busy = false;
}

let toastTimer = 0;
export function toast(html: string, ms = 2200): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('<div id="toast" role="status"></div>');
    document.body.append(el);
  }
  el.innerHTML = html;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove('show'), ms);
}

/** Ask before something that can't be undone: a dialog with a warning sign in the theme's error colour.
 *  Resolves true only on the red button; esc, the backdrop and キャンセル (focused first) all say no. */
export function confirmDanger(title: string, body: string, ok: string): Promise<boolean> {
  return new Promise((resolve) => {
    const el = h(`<div class="modal-bg"><div class="modal danger-modal" role="alertdialog" aria-modal="true" aria-labelledby="dz-title" aria-describedby="dz-body">
      <div class="dz-sign">${icon('alert')}</div>
      <h3 id="dz-title">${title}</h3>
      <p id="dz-body">${body}</p>
      <div class="modal-foot"><button class="btn cancel">キャンセル</button><button class="btn danger ok">${icon('alert')}${ok}</button></div>
    </div></div>`);
    const close = (yes: boolean) => { el.remove(); document.removeEventListener('keydown', onKey, true); resolve(yes); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(false); } };
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t === el || t.closest('.cancel')) close(false);
      else if (t.closest('.ok')) close(true);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.append(el);
    (el.querySelector('.cancel') as HTMLButtonElement).focus();
  });
}

export function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function shake(el: Element | null): void {
  if (!el) return;
  el.classList.remove('shake');
  void (el as HTMLElement).offsetWidth;
  el.classList.add('shake');
}
