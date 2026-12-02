// Login / sign-up / name window (email + password or Google).
import { h, esc, toast } from './ui';
import { icon } from './icons';
import { NameTaken, onlineEnabled, currentUser, displayName, loginGoogle, loginEmail, signupEmail, logout, rename } from './online';

const ERR: Record<string, string> = {
  'auth/invalid-credential': 'メールアドレスかパスワードが違います',
  'auth/invalid-email': 'メールアドレスの形式が正しくありません',
  'auth/email-already-in-use': 'このメールアドレスは登録済みです',
  'auth/weak-password': 'パスワードは 6 文字以上にしてください',
  'auth/popup-closed-by-user': 'ログインがキャンセルされました',
};
const msgOf = (e: unknown) => e instanceof NameTaken ? 'その名前はもう使われています' : ERR[(e as { code?: string }).code ?? ''] ?? String((e as Error).message ?? e);

export function openAccount(): void {
  const el = h(`<div class="modal-bg"><div class="modal acc-modal">
    <div class="modal-head"><h3>${icon('user')}アカウント</h3><button class="icon-btn close">${icon('x')}</button></div>
    <div class="acc-body"></div></div></div>`);
  document.body.append(el);
  const body = el.querySelector('.acc-body') as HTMLElement;
  const close = () => el.remove();
  el.addEventListener('click', (e) => { if (e.target === el || (e.target as HTMLElement).closest('.close')) close(); });

  const render = () => {
    if (!onlineEnabled()) { body.innerHTML = '<p class="dim">オンライン機能（ログイン・ランキング）はまだ設定されていません。</p>'; return; }
    const u = currentUser();
    body.innerHTML = u
      ? `<p>${esc(displayName(u))} としてログイン中</p>
         <label class="acc-field">ランキングに出る名前<input class="acc-name" maxlength="20" value="${esc(displayName(u))}"></label>
         <div class="acc-row"><button class="btn acc-save">名前を保存</button><button class="btn acc-out">ログアウト</button></div>`
      : `<button class="btn acc-google">Google でログイン</button>
         <div class="acc-or">または</div>
         <label class="acc-field">メールアドレス<input class="acc-email" type="email" autocomplete="email"></label>
         <label class="acc-field">パスワード<input class="acc-pw" type="password" autocomplete="current-password"></label>
         <label class="acc-field">名前（新規登録のとき）<input class="acc-new-name" maxlength="20"></label>
         <div class="acc-row"><button class="btn acc-login">ログイン</button><button class="btn acc-signup">新規登録</button></div>
         <p class="acc-err"></p>`;
  };
  const err = (e: unknown) => { const p = body.querySelector('.acc-err'); if (p) p.textContent = msgOf(e); else toast(msgOf(e)); };
  const v = (s: string) => (body.querySelector(s) as HTMLInputElement | null)?.value.trim() ?? '';
  body.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    try {
      if (t.closest('.acc-google')) { await loginGoogle(); close(); toast('ログインしました'); }
      else if (t.closest('.acc-login')) { await loginEmail(v('.acc-email'), v('.acc-pw')); close(); toast('ログインしました'); }
      else if (t.closest('.acc-signup')) { await signupEmail(v('.acc-email'), v('.acc-pw'), v('.acc-new-name')); close(); toast('登録しました'); }
      else if (t.closest('.acc-out')) { await logout(); close(); toast('ログアウトしました'); }
      else if (t.closest('.acc-save')) { await rename(v('.acc-name')); toast('名前を保存しました'); render(); }
    } catch (x) { err(x); }
  });
  render();
}
