export interface DeadFp {
  id: string;
  why: string;
  at: number;
  text: string;
  url: string;
  terms: string[];
}

const SKIP = new Set(
  'The A An In On At Of And But For With From This That These Those It He She They We I January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday According However'.split(
    ' ',
  ),
);

/** Distinctive names in a ruled-out claim: multi-word proper names and long capitalised tokens. */
export function deadTerms(text: string): string[] {
  const out = new Set<string>();
  const multi = text.match(/\b\p{Lu}[\p{L}&.'-]+(?:\s+(?:\p{Lu}[\p{L}&.'-]+|of|de|la|y|&))*\s+\p{Lu}[\p{L}&.'-]+/gu) ?? [];
  for (const m of multi) {
    const words = m.split(/\s+/).filter(w => !SKIP.has(w));
    if (words.length >= 2) out.add(words.join(' '));
  }
  for (const w of text.match(/\b\p{Lu}\p{L}{5,}\b/gu) ?? []) if (!SKIP.has(w)) out.add(w);
  for (const w of text.match(/\b[A-Z]{3,}\b/g) ?? []) out.add(w);
  return [...out].filter(t => !t.startsWith('[')).slice(0, 8);
}

export function normUrl(u: string) {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '')).toLowerCase();
  } catch {
    return u;
  }
}

function esc(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchDead(dead: DeadFp[], url: string, text: string): { node: DeadFp; term?: string } | null {
  const nu = normUrl(url);
  for (const d of dead) if (d.url && normUrl(d.url) === nu) return { node: d };
  // the longest, most specific term wins
  const cands = dead.flatMap(d => d.terms.map(t => ({ d, t }))).sort((a, b) => b.t.length - a.t.length);
  for (const { d, t } of cands) {
    if (t.length < 5) continue;
    if (new RegExp(`(?<![\\p{L}])${esc(t)}(?![\\p{L}])`, 'u').test(text)) return { node: d, term: t };
  }
  return null;
}
