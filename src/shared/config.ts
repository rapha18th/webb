// Public web config. Each build gets its own restricted key (see vite.*.config.ts). Access is governed by Firestore rules.
declare const __WEBB_KEY__: string;
export const firebaseConfig = {
  apiKey: __WEBB_KEY__,
  authDomain: 'helenia-11f98.firebaseapp.com',
  projectId: 'helenia-11f98',
  storageBucket: 'helenia-11f98.firebasestorage.app',
  messagingSenderId: '383490753931',
  appId: '1:383490753931:web:5ebb22d50ee160049f1b8e',
};
export const DATABASE_ID = 'webb';
export const CLOUD_MODEL = 'gemini-3.5-flash';
export const VIEWER_ORIGIN = 'https://webb-dossier.web.app';
