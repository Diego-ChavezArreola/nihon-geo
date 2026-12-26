// Keyboard focus: which keys belong to the focused button, and keeping focus when a screen redraws itself.

/** Screens where tab restarts the quiz. Everywhere else it moves between the buttons as usual. */
export const tabRestarts = (screen: string | undefined): boolean => screen === 'play' || screen === 'result';

/** Enter and space press the focused button or link, so a screen's own shortcuts for them have to wait.
 *  (Mouse-clicked buttons lose focus right away, so this only concerns keyboard users.) */
export function pressesFocused(key: string, tag: string | undefined, screen: string | undefined): boolean {
  if (tabRestarts(screen)) return false;
  if (key === 'Enter') return tag === 'BUTTON' || tag === 'A';
  return key === ' ' && tag === 'BUTTON';
}

/** The data attributes that tell one option button from another. */
const ID_KEYS = ['k', 'v', 'pick', 'theme', 'code', 'region'];

/** Selector that finds the same button again after a redraw, or null when nothing identifies it. */
export function focusSelector(data: Record<string, string | undefined>, row?: string): string | null {
  const own = ID_KEYS.filter((k) => data[k] !== undefined).map((k) => `[data-${k}=${JSON.stringify(data[k])}]`).join('');
  if (!own) return null;
  return (row ? `[data-key=${JSON.stringify(row)}] ` : '') + own;
}

/** Run a redraw that replaces the buttons inside `root`, then put keyboard focus back on the one that had it. */
export function keepFocus(root: HTMLElement, redraw: () => void): void {
  const from = document.activeElement as HTMLElement | null;
  const sel = from && root.contains(from) && from.matches(':focus-visible')
    ? focusSelector(from.dataset, from.closest<HTMLElement>('[data-key]')?.dataset.key)
    : null;
  redraw();
  if (sel) root.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
}
