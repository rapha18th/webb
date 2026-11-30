import type { Arc, ScrubbedArc, VaultEntry } from './types';

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/g;
const ALIAS = /^\[[A-Z]+_[A-Z0-9]+\]$/;

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|mail\.|outlook\.|inbox\.)/i;

/** Name particles and honorifics that are not identifying on their own. */
const PARTICLES = new Set(
  'de da do du dos das del della di la le las los van von der den ter ten el al bin ibn ben mac mc st mr mrs ms dr jr sr the and of y e'.split(' '),
);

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

/** A needle as a regex source: any run of whitespace (space, NBSP, newline) between its words. */
function pattern(needle: string) {
  return needle.trim().split(/[\s ]+/).map(esc).join('[\\s\\u00a0]+');
}

function digits(s: string) {
  return s.replace(/\D/g, '').length;
}

/** Letters and digits only, lower case: "Jane Doe" and "/in/jane_doe" both become "janedoe". */
function compact(s: string) {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Every string that must never cross: the full name plus each part of it except particles. */
export function needles(v: VaultEntry): string[] {
  const out = [v.real];
  if (v.kind === 'source' || v.kind === 'person') {
    const parts = v.real.split(/[\s ]+/).filter(p => p.replace(/[^\p{L}]/gu, '').length >= 2);
    for (const part of parts) if (!PARTICLES.has(part.toLowerCase().replace(/\.$/, ''))) out.push(part);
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

const GENERIC = 'a person with inside knowledge';

/**
 * Nano's replacement leaves the device, so it must not carry the detail it replaces: no digits, no capitalised
 * word from the span, and shorter than the span. Otherwise a fixed generic phrase is used.
 */
export function safeGeneral(span: string, general: string): string {
  const g = general.trim();
  if (!g || /\d/.test(g) || g.length >= span.length) return GENERIC;
  const caps = (span.match(/\p{Lu}[\p{L}'-]+/gu) ?? []).map(w => w.toLowerCase());
  const words = new Set(g.toLowerCase().split(/[^\p{L}'-]+/u));
  if (caps.some(c => words.has(c))) return GENERIC;
  // no meaningful word of the span may survive into its replacement ("worked in the records room" for
  // "worked in the records room of the Panama City office" hides nothing)
  const COMMON = new Set('worked works work person people staff member members employee employees someone office company firm there their about'.split(' '));
  const spanWords = new Set(span.toLowerCase().split(/[^\p{L}'-]+/u).filter(w => w.length >= 4 && !COMMON.has(w)));
  if ([...words].some(w => spanWords.has(w))) return GENERIC;
  return g;
}

/**
 * Find Nano's span in the claim, forgiving case, whitespace and quote style, and return the claim's own text
 * for it. Nothing is locked that is not really in the claim.
 */
export function locateSpan(claim: string, span: string): string | null {
  const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const s = norm(span).replace(/^["'\s]+|["',.;:\s]+$/g, '');
  if (s.length < 6) return null;
  const m = norm(claim).match(new RegExp(pattern(s), 'i'));
  return m && m.index != null ? claim.slice(m.index, m.index + m[0].length) : null;
}

/**
 * Strike removes descriptions of a person. Names are the vault's job, and a bare proper-noun phrase
 * ("Panama City office", "Mossack Fonseca") is what the claim is about, so neither is accepted as a trait.
 */
export function worthStriking(span: string, vault: VaultEntry[]): boolean {
  const s = span.trim();
  if (vault.some(v => (v.kind === 'source' || v.kind === 'person') && v.real.toLowerCase() === s.toLowerCase())) return false;
  const words = s.split(/\s+/);
  const ORG = /^(office|offices|branch|headquarters|hq|bank|company|firm|group|ltd|inc|llc|sa|plc|ministry|department|agency)$/i;
  const proper = words.every((w, i) => /^\p{Lu}/u.test(w) || (i === words.length - 1 && ORG.test(w)) || /^(of|de|la|and|&)$/i.test(w));
  return !proper;
}

/**
 * Lock a description that could identify a source ("the records clerk since 2011"). It leaves the device as its
 * generalisation ("a former employee"), and preflight treats the original exactly like a name.
 */
export function lockTrait(vault: VaultEntry[], span: string, general: string): VaultEntry | null {
  const clean = span.trim();
  if (clean.length < 6 || !worthStriking(clean, vault)) return null;
  const hit = vault.find(v => v.real.toLowerCase() === clean.toLowerCase());
  if (hit) return hit;
  const e: VaultEntry = { real: clean, alias: nextAlias(vault, 'trait'), kind: 'trait', general: safeGeneral(clean, general) };
  vault.push(e);
  // the core of a description travels on its own ("the records room of the Panama City office" -> "records room"),
  // so it is locked too, and preflight blocks it in every other claim
  for (const core of traitCores(clean)) {
    if (core.toLowerCase() === clean.toLowerCase() || !worthStriking(core, vault) || vault.some(v => v.real.toLowerCase() === core.toLowerCase())) continue;
    vault.push({ real: core, alias: nextAlias(vault, 'trait'), kind: 'trait', general: e.general });
  }
  return e;
}

/** "the records room of the Panama City office" -> "records room"; "the night-shift dispatcher since 2009" -> "night-shift dispatcher". */
export function traitCore(span: string): string | null {
  return traitCores(span)[0] ?? null;
}

/**
 * Every lower-case noun phrase introduced by an article or possessive inside a struck description:
 * "worked in the records room of the Panama City office" -> ["records room"]. Proper-noun phrases are left to
 * the claim, and single words are too common to lock.
 */
export function traitCores(span: string): string[] {
  const out: string[] = [];
  const re = /\b(?:the|a|an|her|his|their|its)\s+((?:[\p{Ll}][\p{Ll}-]*\s+){1,2}[\p{Ll}][\p{Ll}-]*)(?=\s+(?:of|at|in|on|for|from|since|until|with|who|which|that|between)\b|\s*[,.;:]|\s*$)/gu;
  for (const m of span.matchAll(re)) if (m[1].length >= 6) out.push(m[1].trim());
  return [...new Set(out)];
}

/** Tenure ("from 2011 until the end", "since 2009") narrows who a source can be. */
const TENURE = /\b(?:from|since|between)\s+(?:(?:early|mid|late)\s+)?(?:19|20)\d{2}(?:\s+(?:until|till|to|and)\s+(?:the\s+end|(?:early|mid|late)\s+)?(?:(?:19|20)\d{2}|[a-z]+)?)?/gi;

/**
 * Code backs up Nano. In a protected claim about a vaulted person, tenure phrases are struck by rule, whatever
 * Nano proposed. Returns the phrases it locked.
 */
export function strikeByRule(claim: string, vault: VaultEntry[]): string[] {
  const people = vault.filter(v => v.kind === 'source' || v.kind === 'person');
  const traits = vault.filter(v => v.kind === 'trait');
  const lower = claim.toLowerCase();
  const about =
    people.some(v => needles(v).some(n => new RegExp(`(?<![\\p{L}\\p{N}])${pattern(n.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u').test(lower))) ||
    traits.some(t => lower.includes(t.real.toLowerCase()));
  if (!about) return [];
  const out: string[] = [];
  for (const m of claim.match(TENURE) ?? []) if (lockTrait(vault, m.trim(), 'for some time')) out.push(m.trim());
  return out;
}

/** Traits first (whole), then contact details, then names. Mutates vault for new contacts. */
export function scrubText(text: string, vault: VaultEntry[]): string {
  let out = text;
  // a trait can hold a name or a phone number, so it goes first and goes whole
  const traits = vault.filter(v => v.kind === 'trait').sort((a, b) => b.real.length - a.real.length);
  for (const t of traits) {
    // swallow a leading article so "The records room" becomes "A section of the office", not "The a section..."
    out = out.replace(new RegExp(`(\\b(?:the|a|an)\\s+)?${pattern(t.real)}`, 'gi'), (m: string, art?: string) => {
      const g = t.general ?? GENERIC;
      const lead = art ?? m;
      return /^[A-Z]/.test(lead) ? g[0].toUpperCase() + g.slice(1) : g;
    });
  }
  // contacts before names, so a name inside an email address cannot split it
  out = out.replace(EMAIL, m => lock(vault, m, 'contact').alias);
  out = out.replace(PHONE, m => (digits(m) >= 9 ? lock(vault, m, 'contact').alias : m));
  out = out.replace(IBAN, m => lock(vault, m, 'contact').alias);
  const pairs: [string, string][] = [];
  for (const v of vault) if (v.kind !== 'trait') for (const n of needles(v)) pairs.push([n, v.alias]);
  pairs.sort((a, b) => b[0].length - a[0].length);
  for (const [needle, alias] of pairs) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern(needle)}(?![\\p{L}\\p{N}])`, 'giu'), alias);
  }
  return out;
}

/** True when a URL carries a protected name, even run together ("/in/janedoe") or split ("jane-doe"). */
export function urlCarries(url: string, vault: VaultEntry[]): boolean {
  const u = compact(decodeURIComponent(url));
  for (const v of vault) {
    if (v.kind !== 'source' && v.kind !== 'person' && v.kind !== 'contact') continue;
    if (compact(v.real).length >= 4 && u.includes(compact(v.real))) return true;
    for (const n of needles(v).slice(1)) if (compact(n).length >= 5 && u.includes(compact(n))) return true;
  }
  return false;
}

export function scrubArc(arc: Arc, vault: VaultEntry[]): ScrubbedArc {
  return {
    lens: arc.lens,
    sources: arc.sources.map(s => {
      const hides = s.protected || urlCarries(s.url, vault);
      return {
        id: s.id,
        label: s.protected ? s.label : scrubText(s.title, vault),
        url: hides ? null : s.url,
        protected: s.protected,
        capturedAt: s.capturedAt,
      };
    }),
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
export function preflight(payload: string, vault: VaultEntry[], opts: { contacts?: boolean } = {}): void {
  const leaks: string[] = [];
  // JSON numbers (timestamps, counts) are not text; a 13-digit epoch must not read as a phone number
  payload = payload.replace(/(":\s*)-?\d+(?:\.\d+)?(?=\s*[,}\]])/g, '$10');
  // JSON escapes a newline as backslash-n; read it as the whitespace it was
  const hay = payload.replace(/\\[nrt]/g, ' ').replace(/ /g, ' ').toLowerCase();
  const flat = compact(hay);
  for (const v of vault) {
    for (const n of needles(v)) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${pattern(n.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u');
      if (re.test(hay)) leaks.push(v.alias);
    }
    // a full name run together, as in a URL handle
    if ((v.kind === 'source' || v.kind === 'person') && /\s/.test(v.real) && flat.includes(compact(v.real))) leaks.push(v.alias);
  }
  if (opts.contacts !== false) {
    for (const m of payload.match(EMAIL) ?? []) leaks.push(`email:${m.length}ch`);
    for (const m of payload.match(PHONE) ?? []) if (digits(m) >= 9) leaks.push(`phone:${digits(m)}d`);
  }
  if (leaks.length) throw new AirlockBreach([...new Set(leaks)]);
}

const TOKEN = String.raw`\[[A-Z]+_[A-Z0-9]+\]`;
const ATTRIBUTION = [
  new RegExp(String.raw`,?\s*(?:says|said|according to)\s+${TOKEN}\.?`, 'gi'),
  new RegExp(String.raw`\b(?:according to|per|says|said|told by)\s+${TOKEN}\s*,?\s*`, 'gi'),
  new RegExp(String.raw`${TOKEN}\s+(?:says|said|states|stated|claims|claimed|recalls|recalled|believes|believed|told \w+)\s*(?:that\s+)?,?\s*`, 'gi'),
];

/**
 * What the web search may see of a scrubbed claim. Attribution to a protected person is dropped, since the
 * search is about the event. If a protected person is still the subject, return null: searching it would be an
 * attempt to find out who they are.
 */
export function searchable(scrubbed: string): string | null {
  let s = scrubbed;
  for (const re of ATTRIBUTION) s = s.replace(re, '');
  s = s.replace(/^[\s,;:.]+/, '').trim().replace(/^[a-z]/, c => c.toUpperCase());
  return new RegExp(TOKEN).test(s) || s.length < 12 ? null : s;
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
