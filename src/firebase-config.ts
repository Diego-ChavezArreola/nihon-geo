// Firebase project for accounts + leaderboards (Firebase console → Project settings → Your apps → Web app → config).
// The browser receives this Firebase-only key. Restrict it in Google Cloud and enforce Firestore rules.
export const FIREBASE = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() ?? '',
  authDomain: 'nihon-geo.firebaseapp.com',
  projectId: 'nihon-geo',
  appId: '1:244213368811:web:1414601025183728c93bae',
};
