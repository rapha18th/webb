import type { ArcNode, Synthesis, VaultEntry } from './types';
import { ALIAS_SPLIT } from './airlock';

type SrcLite = { id: string; label: string; url: string | null; protected: boolean; capturedAt: number };

export interface RenderOpts {
  /** local: aliases shown as the real name with a lock. remote: aliases shown as redaction bars. */
  mode: 'local' | 'remote';
  vault?: VaultEntry[];
  onNode?: (n: ArcNode, el: HTMLElement) => void;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...kids: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(c));
  return el;
}

/** Render text, turning alias tokens into a lock chip (local) or a redaction bar (remote). */
export function rich(text: string, o: RenderOpts): DocumentFragment {
  const f = document.createDocumentFragment();
  for (const part of text.split(ALIAS_SPLIT)) {
    if (!part) continue;
    if (/^\[[A-Z]+_[A-Z0-9]+\]$/.test(part)) {
      if (o.mode === 'local') {
        const v = o.vault?.find(x => x.alias === part);
        f.append(h('span', { class: 'lockname', title: `Sent to the cloud as ${part}` }, v ? v.real : part));
      } else {
        const w = Math.max(5, Math.min(14, part.length - 2));
        f.append(
          h('span', { class: 'bar', title: 'Identity locked on the reporter’s device', 'data-alias': part }, '█'.repeat(w)),
        );
      }
    } else f.append(part);
  }
  return f;
}

/**
 * Google Search grounding asks that its search suggestions be shown with the grounded answer, as served.
 * Dossiers are world-writable, so the markup goes into a sandboxed frame with scripts off: it can style itself
 * and open links in a new tab, and nothing else.
 */
export function searchChips(html?: string): HTMLElement | null {
  if (!html) return null;
  const f = document.createElement('iframe');
  f.className = 'entry';
  f.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  f.setAttribute('title', 'Google Search suggestions');
  f.setAttribute('loading', 'lazy');
  f.srcdoc = `<!doctype html><base target="_blank"><style>body{margin:0}</style>${html}`;
  return f;
}

/** Dossiers are world-writable: only http(s) links are ever rendered. */
export function safeHref(u: string | null | undefined): string | null {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch {
    return null;
  }
}

export function fmtTime(t: number) {
  const d = new Date(t);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function nodeEl(n: ArcNode, src: SrcLite | undefined, o: RenderOpts, flags: { contra: boolean; dead: boolean }) {
  const label = src ? src.label : '';
  const el = h(
    'li',
    { class: `node k-${n.kind}${flags.contra ? ' contra' : ''}${flags.dead || n.kind === 'deadend' ? ' dead' : ''}`, 'data-id': n.id },
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'nid' }, n.id),
      n.date ? h('span', { class: 'date' }, rich(n.date, o)) : null,
      h('span', { class: 'src' + (src?.protected ? ' prot' : '') }, src?.protected ? '■ ' : '', rich(label, o)),
    ),
    h('p', { class: 'txt' }, rich(n.text, o)),
    n.why ? h('p', { class: 'why' }, 'Dead end: ', rich(n.why, o)) : null,
    n.check
      ? h(
          'div',
          { class: `check v-${n.check.verdict.replace(' ', '-')}` },
          h('span', { class: 'verdict' }, n.check.verdict === 'no record' ? 'No public record' : `Public record ${n.check.verdict}`),
          ' ',
          rich(n.check.note, o),
          n.check.sources.length
            ? h(
                'span',
                { class: 'cites' },
                ...n.check.sources.map((s, i) => h('a', { href: safeHref(s.uri), target: '_blank', rel: 'noopener noreferrer', title: s.title }, `[${i + 1}] ${s.title}`)),
              )
            : null,
          searchChips(n.check.entryPoint),
        )
      : null,
    n.hold && o.mode === 'local' ? h('p', { class: 'hold' }, 'Held on this device. ', n.hold) : null,
  );
  o.onNode?.(n, el);
  return el;
}

export function renderArc(
  root: HTMLElement,
  data: { sources: SrcLite[]; nodes: ArcNode[]; synthesis?: Synthesis | null },
  o: RenderOpts,
) {
  root.replaceChildren();
  const byId = new Map(data.nodes.map(n => [n.id, n]));
  const srcOf = (n: ArcNode) => data.sources.find(s => s.id === n.sourceId);
  const syn = data.synthesis;
  const contraIds = new Set((syn?.contradictions ?? []).flatMap(c => [c.a, c.b]));
  const deadIds = new Set(syn?.deadEnds ?? []);

  if (!data.nodes.length) {
    root.append(h('p', { class: 'empty' }, 'Nothing captured yet.'));
    return;
  }

  if (syn) {
    root.append(h('p', { class: 'headline' }, rich(syn.headline, o)));
    if (syn.contradictions.length) {
      const box = h('section', { class: 'contras' }, h('h3', {}, `Contradictions · ${syn.contradictions.length}`));
      for (const c of syn.contradictions) {
        const a = byId.get(c.a);
        const b = byId.get(c.b);
        box.append(
          h(
            'div',
            { class: 'contra-card' },
            h('p', { class: 'why' }, rich(c.why, o)),
            a ? h('p', { class: 'side' }, h('b', {}, c.a), ' ', rich(a.text, o)) : null,
            b ? h('p', { class: 'side' }, h('b', {}, c.b), ' ', rich(b.text, o)) : null,
          ),
        );
      }
      root.append(box);
    }
  }

  const placed = new Set<string>();
  const chapters = syn?.chapters?.length ? syn.chapters : [{ title: 'Trail', nodeIds: data.nodes.map(n => n.id) }];
  chapters.forEach((ch, i) => {
    const list = h('ol', { class: 'nodes' });
    for (const id of ch.nodeIds) {
      const n = byId.get(id);
      if (!n || placed.has(id)) continue;
      placed.add(id);
      list.append(nodeEl(n, srcOf(n), o, { contra: contraIds.has(id), dead: deadIds.has(id) }));
    }
    if (list.childElementCount)
      root.append(h('section', { class: 'chapter' }, h('h3', {}, h('span', { class: 'num' }, `${i + 1}`), rich(ch.title, o)), list));
  });
  const rest = data.nodes.filter(n => !placed.has(n.id));
  if (rest.length) {
    const list = h('ol', { class: 'nodes' });
    for (const n of rest) list.append(nodeEl(n, srcOf(n), o, { contra: contraIds.has(n.id), dead: deadIds.has(n.id) }));
    root.append(h('section', { class: 'chapter' }, h('h3', {}, h('span', { class: 'num' }, '+'), 'Since the last audit'), list));
  }

  if (syn && (syn.gaps.length || syn.next.length)) {
    const s = h('section', { class: 'gaps' });
    if (syn.gaps.length) s.append(h('h3', {}, 'Unproven'), h('ul', {}, ...syn.gaps.map(g => h('li', {}, rich(g, o)))));
    if (syn.next.length) s.append(h('h3', {}, 'Next checks'), h('ol', {}, ...syn.next.map(g => h('li', {}, rich(g, o)))));
    root.append(s);
  }
}

export function brief(
  title: string,
  data: { sources: SrcLite[]; nodes: ArcNode[]; synthesis?: Synthesis | null },
  map: (s: string) => string,
): string {
  const syn = data.synthesis;
  const L: string[] = [`# ${title}`, ''];
  if (syn) L.push(map(syn.headline), '');
  if (syn?.contradictions.length) {
    L.push('## Contradictions');
    for (const c of syn.contradictions) L.push(`- **${c.a} vs ${c.b}**: ${map(c.why)}`);
    L.push('');
  }
  L.push('## Timeline');
  for (const n of data.nodes) {
    const s = data.sources.find(x => x.id === n.sourceId);
    L.push(`- ${n.id}${n.date ? ` (${map(n.date)})` : ''} ${map(n.text)} _[${map(s?.label ?? '')}]_${n.kind === 'deadend' ? ' **dead end**' : ''}`);
  }
  if (syn?.gaps.length) L.push('', '## Unproven', ...syn.gaps.map(g => `- ${map(g)}`));
  if (syn?.next.length) L.push('', '## Next checks', ...syn.next.map((g, i) => `${i + 1}. ${map(g)}`));
  L.push('', '## Sources');
  for (const s of data.sources) L.push(`- ${s.id} ${map(s.label)}${s.url ? ` <${s.url}>` : ' (protected)'}`);
  return L.join('\n');
}
