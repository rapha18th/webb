import { getFirestore, doc, setDoc, getDoc } from 'firebase/firestore';
import { app } from './ai';
import { DATABASE_ID } from './config';
import type { Dossier } from './types';

const db = getFirestore(app, DATABASE_ID);

export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

/** Snapshots are immutable: each sync writes a fresh unguessable id. */
export async function publish(d: Dossier): Promise<string> {
  const id = newId();
  await setDoc(doc(db, 'dossiers', id), JSON.parse(JSON.stringify(d)));
  return id;
}

export async function load(id: string): Promise<Dossier | null> {
  const s = await getDoc(doc(db, 'dossiers', id));
  return s.exists() ? (s.data() as Dossier) : null;
}
