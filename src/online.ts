// Accounts (email / Google) and leaderboards on Firebase. The SDK is only loaded when online features are used.
// Firestore layout:
//   boards/{boardKey}/scores/{uid}  best run per player and board: { name, score, acc, time, correct, total, at }
//   users/{uid}                     { name, total, boards: { [boardKey]: points } }  → overall ranking by total
import { FIREBASE } from './firebase-config';
import type { User } from 'firebase/auth';

export const onlineEnabled = () => !!FIREBASE.apiKey;

type Fb = {
  auth: typeof import('firebase/auth');
  fs: typeof import('firebase/firestore');
  a: import('firebase/auth').Auth;
  db: import('firebase/firestore').Firestore;
};
let fbP: Promise<Fb> | null = null;
function fb(): Promise<Fb> {
  return (fbP ??= (async () => {
    const [{ initializeApp }, auth, fs] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
    const app = initializeApp(FIREBASE);
    const a = auth.getAuth(app);
    a.onAuthStateChanged((u) => { user = u; for (const l of listeners) l(u); });
    return { auth, fs, a, db: fs.getFirestore(app) };
  })());
}

let user: User | null = null;
const listeners = new Set<(u: User | null) => void>();
export const currentUser = () => user;
export function onAuth(l: (u: User | null) => void): () => void {
  listeners.add(l);
  if (onlineEnabled()) void fb();
  return () => listeners.delete(l);
}
export const displayName = (u: User | null = user) => (u?.displayName || u?.email?.split('@')[0] || 'player').slice(0, 20);

export async function loginGoogle(): Promise<void> {
  const { auth, a } = await fb();
  await auth.signInWithPopup(a, new auth.GoogleAuthProvider());
}
export async function loginEmail(email: string, pw: string): Promise<void> {
  const { auth, a } = await fb();
  await auth.signInWithEmailAndPassword(a, email, pw);
}
export async function signupEmail(email: string, pw: string, name: string): Promise<void> {
  const { auth, a } = await fb();
  const c = await auth.createUserWithEmailAndPassword(a, email, pw);
  if (name) await auth.updateProfile(c.user, { displayName: name.slice(0, 20) });
  user = a.currentUser;
  for (const l of listeners) l(user);
}
export async function logout(): Promise<void> {
  const { auth, a } = await fb();
  await auth.signOut(a);
}
export async function rename(name: string): Promise<void> {
  const { auth, fs, a, db } = await fb();
  if (!a.currentUser) return;
  await auth.updateProfile(a.currentUser, { displayName: name.slice(0, 20) });
  await fs.setDoc(fs.doc(db, 'users', a.currentUser.uid), { name: name.slice(0, 20) }, { merge: true });
  user = a.currentUser;
  for (const l of listeners) l(user);
}

// ---------------------------------------------------------------- scores
export interface Run { board: string; acc: number; time: number; correct: number; total: number; difficulty: string }
const MULT: Record<string, number> = { easy: 1, hard: 1.5, hardcore: 2 };
/** Sort value: hardcore = longest no-miss streak; otherwise accuracy first, then speed. */
export const scoreOf = (r: Run) => (r.difficulty === 'hardcore' ? r.correct * 1e6 - Math.min(r.time, 999_999) / 1000 : Math.round(r.acc * 1000) * 1e6 + (1e6 - Math.min(r.time, 999_999)));
/** Points toward the overall ranking (best per board, summed): correct × difficulty × accuracy × speed bonus
 *  (up to +50% when answering in about 1 s per question, nothing extra at 10 s or slower). */
export function pointsOf(r: Run): number {
  const sec = r.time / 1000 / Math.max(1, r.correct + (r.difficulty === 'hardcore' ? 1 : r.total - r.correct));
  const speed = 1 + 0.5 * Math.min(1, Math.max(0, (10 - sec) / 9));
  return Math.round(r.correct * (MULT[r.difficulty] ?? 1) * (r.difficulty === 'hardcore' ? 1 : r.acc) * speed);
}
const safeKey = (k: string) => k.replace(/\//g, '_');

export interface Entry { uid: string; name: string; score: number; acc: number; time: number; correct: number; total: number }

/** Save a run if it beats the player's best on that board. Returns the player's rank on the board. */
export async function submitRun(r: Run): Promise<{ best: boolean; rank: number } | null> {
  if (!onlineEnabled()) return null;
  const { fs, a, db } = await fb();
  const u = a.currentUser;
  if (!u) return null;
  const board = safeKey(r.board);
  const ref = fs.doc(db, 'boards', board, 'scores', u.uid);
  const score = scoreOf(r);
  const old = await fs.getDoc(ref);
  const best = !old.exists() || (old.data().score ?? -Infinity) < score;
  if (best) {
    await fs.setDoc(ref, { name: displayName(u), score, acc: r.acc, time: r.time, correct: r.correct, total: r.total, at: Date.now() });
    const uref = fs.doc(db, 'users', u.uid);
    const ud = await fs.getDoc(uref);
    const boards: Record<string, number> = { ...(ud.exists() ? ud.data().boards : {}) };
    boards[board] = Math.max(boards[board] ?? 0, pointsOf(r));
    await fs.setDoc(uref, { name: displayName(u), boards, total: Object.values(boards).reduce((s, v) => s + v, 0) }, { merge: true });
  }
  const mine = best ? score : old.data()!.score;
  const above = await fs.getCountFromServer(fs.query(fs.collection(db, 'boards', board, 'scores'), fs.where('score', '>', mine)));
  return { best, rank: above.data().count + 1 };
}

export async function topBoard(boardKey: string, n = 50): Promise<Entry[]> {
  const { fs, db } = await fb();
  const q = fs.query(fs.collection(db, 'boards', safeKey(boardKey), 'scores'), fs.orderBy('score', 'desc'), fs.limit(n));
  return (await fs.getDocs(q)).docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<Entry, 'uid'>) }));
}
export async function topOverall(n = 50): Promise<{ uid: string; name: string; total: number; boards: number }[]> {
  const { fs, db } = await fb();
  const q = fs.query(fs.collection(db, 'users'), fs.orderBy('total', 'desc'), fs.limit(n));
  return (await fs.getDocs(q)).docs.map((d) => ({ uid: d.id, name: d.data().name, total: d.data().total ?? 0, boards: Object.keys(d.data().boards ?? {}).length }));
}
