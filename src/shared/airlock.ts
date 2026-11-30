import type { Arc, ScrubbedArc, VaultEntry } from './types';

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/g;
const ALIAS = /^\[[A-Z]+_[A-Z0-9]+\]$/;

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|mail\.|outlook\.|inbox\.)/i;

export function isProtectedUrl(url: string): boolean {
  if (url.startsWith('file:')) return true;
  try {
    const u = new URL(url);
    return PRIVATE_HOST.test(u.hostname) || u.hostname.endsWith('.local');
  } catch {
    return true;
  }
}

function esc(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function digits(s: string) {
  return s.replace(/\D/g, '').length;
}

/** Every string that must never cross: the full name plus each distinctive part of it. */
export function needles(v: VaultEntry): string[] {
  const out = [v.real];
  if (v.kind === 'source' || v.kind === 'person') {
    for (const part of v.real.split(/\s+/)) {
      if (part.length >= 4 && /^\p{Lu}/u.test(part)) out.push(part);
    }
  }
  return out;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function nextAlias(vault: VaultEntry[], kind: VaultEntry['kind']): string {
  const n = vault.filter(v => v.kind === kind).length;
  if (kind === 'source') return `[SOURCE_${LETTERS[n % 26]}${n >= 26 ? Math.floor(n / 26) : ''}]`;
  if (kind === 'person') return `[PERSON_${n + 1}]`;
  if (kind === 'contact') return `[CONTACT_${n + 1}]`;
  if (kind === 'trait') return `[TRAIT_${n + 1}]`;
  return `[DOC_${n + 1}]`;
}

export function lock(vault: VaultEntry[], real: string, kind: VaultEntry['kind']): VaultEntry {
  const clean = real.trim();
  const hit = vault.find(v => v.real.toLowerCase() === clean.toLowerCase());
  if (hit) return hit;
  const e: VaultEntry = { real: clean, alias: nextAlias(vault, kind), kind };
  vault.push(e);
  return e;
}

/**
 * Lock a description that could identify a source ("the records clerk since 2011"). It leaves the device as its
 * generalisation ("a former employee"), and preflight treats the original exactly like a name.
 */
export function lockTrait(vault: VaultEntry[], span: string, general: string): VaultEntry | null {
  const clean = span.trim();
  if (clean.length < 6) return null;
  const hit = vault.find(v => v.real.toLowerCase() === clean.toLowerCase());
  if (hit) return hit;
  const e: VaultEntry = { real: clean, alias: nextAlias(vault, 'trait'), kind: 'trait', general: general.trim() || 'a person' };
  vault.push(e);
  return e;
}

/** Contacts first, then traits, then names. Mutates vault for new contacts. */
export function scrubText(text: string, vault: VaultEntry[]): string {
  let out = text;
  // contact details first, whole, so a name inside an email address cannot split it
  out = out.replace(EMAIL, m => lock(vault, m, 'contact').alias);
  out = out.replace(PHONE, m => (digits(m) >= 9 ? lock(vault, m, 'contact').alias : m));
  out = out.replace(IBAN, m => lock(vault, m, 'contact').alias);
  // traits before names, so a description that contains a name is replaced whole
  const traits = vault.filter(v => v.kind === 'trait').sort((a, b) => b.real.length - a.real.length);
  for (const t of traits) out = out.replace(new RegExp(esc(t.real), 'gi'), t.general ?? 'a person');
  const pairs: [string, string][] = [];
  for (const v of vault) if (v.kind !== 'trait') for (const n of needles(v)) pairs.push([n, v.alias]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  for (const [needle, alias] of pairs) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(needle)}(?![\\p{L}\\p{N}])`, 'giu'), alias);
  }
  return out;
}

export function scrubArc(arc: Arc, vault: VaultEntry[]): ScrubbedArc {
  return {
    lens: arc.lens,
    sources: arc.sources.map(s => ({
      id: s.id,
      label: s.protected ? s.label : scrubText(s.title, vault),
      url: s.protected ? null : s.url,
      protected: s.protected,
      capturedAt: s.capturedAt,
    })),
    nodes: arc.nodes.map(n => ({ ...n, text: scrubText(n.text, vault), date: n.date ? scrubText(n.date, vault) : n.date })),
  };
}

export class AirlockBreach extends Error {
  leaks: string[];
  constructor(leaks: string[]) {
    super(`Airlock blocked ${leaks.length} protected string(s)`);
    this.leaks = leaks;
  }
}

/** Last check before anything leaves the device. Throws if a protected string survives. */
export function preflight(payload: string, vault: VaultEntry[]): void {
  const leaks: string[] = [];
  // JSON numbers (timestamps, counts) are not text; a 13-digit epoch must not read as a phone number
  payload = payload.replace(/(":\s*)-?\d+(?:\.\d+)?(?=\s*[,}\]])/g, '$10');
  const hay = payload.toLowerCase();
  for (const v of vault) {
    for (const n of needles(v)) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc(n.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u');
      if (re.test(hay)) leaks.push(v.alias);
    }
  }
  for (const m of payload.match(EMAIL) ?? []) leaks.push(`email:${m.length}ch`);
  for (const m of payload.match(PHONE) ?? []) if (digits(m) >= 9) leaks.push(`phone:${digits(m)}d`);
  if (leaks.length) throw new AirlockBreach([...new Set(leaks)]);
}

/** Local only: put real names back for the person who owns the vault. */
export function rehydrate(text: string, vault: VaultEntry[]): string {
  let out = text;
  for (const v of vault) out = out.split(v.alias).join(v.real);
  return out;
}

export function isAlias(s: string) {
  return ALIAS.test(s);
}

export const ALIAS_SPLIT = /(\[[A-Z]+_[A-Z0-9]+\])/g;
