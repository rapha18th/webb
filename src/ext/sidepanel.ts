import '../shared/style.css';
import './panel.css';
import type { Arc, ArcNode, Dossier, Synthesis, VaultEntry } from '../shared/types';
import { isProtectedUrl, lock, lockTrait, locateSpan, searchable, strikeByRule, scrubArc, preflight, rehydrate, scrubText, AirlockBreach } from '../shared/airlock';
import { extract, synthesize, nanoStatus, warmNano, strike, corroborate, corroboratePrompt, type NanoState } from '../shared/ai';
import { renderArc, h, brief, fmtTime, rich, searchChips } from '../shared/render';
import { publish } from '../shared/store';
import { CLOUD_MODEL, VIEWER_ORIGIN } from '../shared/config';
import { deadTerms, matchDead, type DeadFp } from './guard';

/* ---------------- state (on this device only) ---------------- */

interface Wire {
  local?: {
    title: string;
    excerpt: string;
    locked: string[];
    struck?: { span: string; general: string }[];
    where: string;
    ms: number;
    at: number;
    prot: boolean;
  };
  cloud?: { payload: string; bytes: number; ms: number; at: number; ok: boolean; blocked?: string[]; where: string };
  searches?: { id: string; sent: string; queries: string[]; sources: { uri: string; title: string }[]; ms: number; verdict: string; entryPoint?: string }[];
}

let arc: Arc = { lens: 'investigation', sources: [], nodes: [] };
let vault: VaultEntry[] = [];
let wire: Wire = {};
let links: { id: string; at: number }[] = [];
let nano: NanoState = 'missing';
let view: 'arc' | 'wire' | 'vault' = 'arc';

async function loadState() {
  const s = (await chrome.storage.local.get(['arc', 'vault', 'wire', 'links'])) as any;
  if (s.arc) arc = s.arc;
  if (s.vault) vault = s.vault;
  if (s.wire) wire = s.wire;
  if (s.links) links = s.links;
}
function save() {
  return chrome.storage.local.set({ arc, vault, wire, links });
}

/* ---------------- dom ---------------- */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (msg: string, tone: '' | 'err' | 'ok' = '') => {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + tone;
};

function lensWord(kind: 'claim' | 'source') {
  if (arc.lens === 'work') return kind === 'claim' ? 'finding' : 'page';
  return kind;
}

function renderBadges() {
  const nb = $('nano');
  const map: Record<NanoState, [string, string]> = {
    available: ['dev', 'Nano ready'],
    downloadable: ['off', 'Nano: tap to download'],
    downloading: ['off', 'Nano downloading'],
    unavailable: ['off', 'Nano unavailable'],
    missing: ['off', 'No Prompt API'],
  };
  const [cls, txt] = map[nano];
  nb.className = 'badge ' + cls;
  nb.textContent = '● ' + txt;
  $('cloud').textContent = '○ ' + CLOUD_MODEL;
  $('lens').textContent = arc.lens === 'investigation' ? 'Investigation' : 'Work arc';
  $('count').textContent = `${arc.sources.length} ${lensWord('source')}s · ${arc.nodes.length} ${lensWord('claim')}s · ${vault.length} locked`;
}

function render() {
  renderBadges();
  for (const t of ['arc', 'wire', 'vault'] as const) {
    $('tab-' + t).classList.toggle('on', view === t);
    $('view-' + t).hidden = view !== t;
  }
  if (view === 'arc') renderArcView();
  if (view === 'wire') renderWire();
  if (view === 'vault') renderVault();
  $('audit').toggleAttribute('disabled', !arc.nodes.length);
  $('corroborate').toggleAttribute('disabled', !arc.nodes.length);
  $('publish').toggleAttribute('disabled', !arc.nodes.length);
  $('export').toggleAttribute('disabled', !arc.nodes.length);
  $('latest').replaceChildren(
    ...(links[0]
      ? [h('a', { href: `${VIEWER_ORIGIN}/d/${links[0].id}`, target: '_blank' }, `Last dossier · ${fmtTime(links[0].at)}`)]
      : []),
  );
}

function renderArcView() {
  const root = $('view-arc');
  renderArc(root, { sources: arc.sources.map(s => ({ ...s, url: s.url })), nodes: arc.nodes, synthesis: arc.synthesis }, {
    mode: 'local',
    vault,
    onNode: (n, el) => {
      const src = arc.sources.find(s => s.id === n.sourceId);
      const acts = h(
        'div',
        { class: 'acts' },
        src && !src.protected
          ? h('button', { class: 'btn small ghost', onclick: () => chrome.tabs.create({ url: src.url }) }, 'Open')
          : null,
        n.hold
          ? h('button', { class: 'btn small primary', onclick: () => clearHold(n) }, 'Cleared to send')
          : h('button', { class: 'btn small ghost', onclick: () => checkNodes([n]) }, 'Check web'),
        n.kind === 'deadend'
          ? h('button', { class: 'btn small ghost', onclick: () => setDead(n, null) }, 'Revive')
          : h('button', { class: 'btn small ghost', onclick: () => askDead(n, el) }, 'Dead end'),
        h('button', { class: 'btn small ghost', onclick: () => dropNode(n) }, 'Drop'),
      );
      el.append(acts);
    },
  });
}

function askDead(n: ArcNode, el: HTMLElement) {
  if (el.querySelector('.deadform')) return;
  const input = h('input', { class: 'in', placeholder: 'Why is this a dead end?' }) as HTMLInputElement;
  const form = h(
    'form',
    { class: 'deadform', onsubmit: (e: Event) => (e.preventDefault(), setDead(n, input.value.trim() || 'Ruled out')) },
    input,
    h('button', { class: 'btn small primary' }, 'Mark'),
  );
  el.append(form);
  input.focus();
}

async function setDead(n: ArcNode, why: string | null) {
  const node = arc.nodes.find(x => x.id === n.id)!;
  if (why == null) {
    node.kind = 'claim';
    delete node.why;
  } else {
    node.kind = 'deadend';
    node.why = why;
    node.at = node.at || Date.now();
  }
  await save();
  await pushGuard();
  render();
}

async function clearHold(n: ArcNode) {
  const node = arc.nodes.find(x => x.id === n.id);
  if (!node) return;
  delete node.hold;
  await save();
  status(`${n.id} cleared. It can now leave as scrubbed text.`, 'ok');
  render();
}

async function dropNode(n: ArcNode) {
  arc.nodes = arc.nodes.filter(x => x.id !== n.id);
  await save();
  render();
}

function renderWire() {
  const root = $('view-wire');
  root.replaceChildren();
  const L = wire.local;
  const C = wire.cloud;
  const left = h(
    'div',
    { class: 'col local' },
    h('h4', {}, 'On this device'),
    L
      ? h(
          'div',
          {},
          h('div', { class: 'wmeta' }, badge(L.where, L.ms), L.prot ? h('span', { class: 'badge off' }, 'protected') : null),
          h('p', { class: 'wtitle' }, L.title),
          h('pre', { class: 'raw' }, L.excerpt),
          L.locked.length ? h('p', { class: 'wsub' }, 'Locked from this page') : null,
          h('ul', { class: 'pairs' }, ...L.locked.map(a => {
            const v = vault.find(x => x.alias === a);
            return h('li', {}, h('span', { class: 'real' }, v?.real ?? '?'), h('span', { class: 'arrow' }, '→'), h('code', {}, a));
          })),
          L.struck?.length ? h('p', { class: 'wsub' }, 'Struck by Nano: could identify the source') : null,
          L.struck?.length
            ? h('ul', { class: 'struck' }, ...L.struck.map(s => h('li', {}, h('s', {}, s.span), h('span', { class: 'arrow' }, '→'), h('em', {}, s.general))))
            : null,
        )
      : h('p', { class: 'empty' }, 'Capture a tab to see what Nano read.'),
  );
  const right = h(
    'div',
    { class: 'col cloud' },
    h('h4', {}, 'Crossed the wire'),
    C
      ? h(
          'div',
          {},
          h(
            'div',
            { class: 'wmeta' },
            C.ok ? badge(C.where, C.ms) : h('span', { class: 'badge off' }, 'blocked'),
            h('span', { class: 'badge' }, `${(C.bytes / 1024).toFixed(1)} KB`),
            h('span', { class: 'badge ' + (C.ok ? 'dev' : 'off') }, C.ok ? 'preflight: 0 leaks' : `preflight: ${C.blocked?.length} leaks`),
          ),
          h('pre', { class: 'payload' }, rich(C.payload, { mode: 'remote' })),
        )
      : wire.searches?.length
        ? null
        : h('p', { class: 'empty' }, 'Nothing has left this device yet.'),
    wire.searches?.length ? h('p', { class: 'wsub' }, 'Web searches by the cloud') : null,
    ...(wire.searches ?? []).map(s =>
      h(
        'div',
        { class: 'search' },
        h('div', { class: 'wmeta' }, h('span', { class: 'badge cloud' }, `${s.id} · search · ${s.ms} ms`), h('span', { class: 'badge v-' + s.verdict.replace(' ', '-') }, s.verdict)),
        h('pre', { class: 'payload' }, rich(s.sent.split('\n').find(l => l.startsWith('CLAIM:')) ?? '', { mode: 'remote' })),
        s.queries.length
          ? h(
              'ul',
              { class: 'queries' },
              ...s.queries.slice(0, 6).map(q => h('li', {}, h('code', {}, q))),
              s.queries.length > 6 ? h('li', { class: 'more' }, `and ${s.queries.length - 6} more searches`) : null,
            )
          : null,
        entry(s.entryPoint),
      ),
    ),
  );
  root.append(h('div', { class: 'split' }, left, right));
}

const entry = searchChips;

function badge(where: string, ms: number) {
  return where === 'on_device'
    ? h('span', { class: 'badge dev' }, `on-device · ${ms} ms`)
    : h('span', { class: 'badge cloud' }, `cloud · ${ms} ms`);
}

function renderVault() {
  const root = $('view-vault');
  root.replaceChildren();
  const input = h('input', { class: 'in', placeholder: 'Protect a name, codename or number' }) as HTMLInputElement;
  root.append(
    h('p', { class: 'note' }, 'These stay in this browser. Everything that leaves carries the alias instead.'),
    h(
      'form',
      {
        class: 'row',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          if (!input.value.trim()) return;
          lock(vault, input.value, 'source');
          await save();
          render();
        },
      },
      input,
      h('button', { class: 'btn small primary' }, 'Lock'),
    ),
  );
  if (!vault.length) return root.append(h('p', { class: 'empty' }, 'The vault is empty.'));
  root.append(
    h(
      'ul',
      { class: 'vault' },
      ...vault.map(v =>
        h(
          'li',
          {},
          h('code', {}, v.alias),
          h('span', { class: 'real' }, v.real),
          h('span', { class: 'kind' }, v.kind === 'trait' ? `sent as “${v.general}”` : v.kind),
          h(
            'button',
            {
              class: 'btn small ghost',
              title: 'Release: this name will be sent as written',
              onclick: async () => {
                vault = vault.filter(x => x !== v);
                await save();
                render();
              },
            },
            'Release',
          ),
        ),
      ),
    ),
  );
}

/* ---------------- capture (Nano) ---------------- */

async function readTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('No active tab');
  if (!tab.url) {
    const fileOk = await chrome.extension.isAllowedFileSchemeAccess();
    throw new Error(
      fileOk
        ? 'Chrome will not let Webb read this tab.'
        : 'Chrome will not let Webb read this tab. For local files, open Webb’s details in chrome://extensions and turn on “Allow access to file URLs”.',
    );
  }
  if (/^(chrome|edge|about|chrome-extension):/.test(tab.url)) throw new Error('Chrome pages cannot be captured');
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const sel = String(getSelection() ?? '').trim();
      const main = document.querySelector('main, article, [role=main]') as HTMLElement | null;
      const text = (sel || (main ?? document.body).innerText || '').replace(/\n{3,}/g, '\n\n').trim();
      return { title: document.title, url: location.href, text, sel: !!sel };
    },
  });
  return res.result as { title: string; url: string; text: string; sel: boolean };
}

async function capture() {
  const btn = $('capture') as HTMLButtonElement;
  btn.disabled = true;
  try {
    const page = await readTab();
    const prot = ($('protect') as HTMLInputElement).checked || isProtectedUrl(page.url);
    status(prot ? 'Protected page. Reading with Nano on this device only…' : 'Reading with Nano…');
    const sid = 's' + (arc.sources.length + 1);
    let label = page.title || page.url;
    if (prot) label = lock(vault, page.title || 'Untitled document', 'document').alias;

    let r;
    try {
      // a public page may still name someone in the vault, and its cloud fallback must not carry that name
      r = prot
        ? await extract(page.title, page.text, arc.lens, true)
        : await extract(scrubText(page.title, vault), scrubText(page.text, vault), arc.lens, false);
    } catch (e: any) {
      if (prot)
        throw new Error(
          `Nano is not available, so this protected page stays unread. It will never be sent to the cloud. (${e?.message ?? e})`,
        );
      throw e;
    }
    const x = r.value;
    const locked: string[] = [];
    if (prot) for (const p of x.people ?? []) if (p.trim().length > 2) locked.push(lock(vault, p, 'source').alias);
    for (const c of x.contacts ?? []) if (c.trim().length > 4) locked.push(lock(vault, c, 'contact').alias);
    // names Nano missed but the vault already knows still get scrubbed at the wire

    arc.sources.push({ id: sid, url: page.url, title: page.title, protected: prot, capturedAt: Date.now(), label });
    let n = arc.nodes.reduce((m, x) => Math.max(m, +x.id.slice(1) || 0), 0);
    for (const c of x.claims ?? []) {
      if (!c.text?.trim()) continue;
      arc.nodes.push({ id: 'n' + ++n, sourceId: sid, kind: 'claim', text: c.text.trim(), date: c.date?.trim() || undefined, at: Date.now() });
    }
    // Strike: Nano finds descriptions that could still identify the source, on this device only.
    const fresh = arc.nodes.filter(z => z.sourceId === sid);
    const struck: { span: string; general: string }[] = [];
    let strikeNote = '';
    if (prot && fresh.length) {
      status(`Nano is striking anything that could identify the source…`);
      // Fail closed: a claim Strike could not clear stays on this device until the reporter clears it.
      try {
        const sr = await strike(fresh.map(z => ({ id: z.id, text: z.text })));
        for (const s of sr.value) {
          const node = fresh.find(z => z.id === s.id);
          if (!node || !s.span) continue;
          // Nano cannot invent what gets locked: only the claim's own text is accepted
          const own = locateSpan(node.text, s.span);
          if (!own) {
            node.hold = 'Nano flagged a phrase here that Webb could not match. Read it before clearing.';
            continue;
          }
          const t = lockTrait(vault, own, s.general);
          if (t) struck.push({ span: own, general: t.general ?? '' });
        }
        // code backs up Nano: tenure in a claim about the source is struck by rule
        for (const z of fresh) for (const span of strikeByRule(z.text, vault)) struck.push({ span, general: 'for some time' });
        if (!sr.value.length) for (const z of fresh) z.hold = 'Nano struck nothing on this page. Read it before clearing.';
        const held = fresh.filter(z => z.hold).length;
        strikeNote = `${struck.length ? ` · struck ${struck.length}` : ''}${held ? ` · ${held} held for review` : ''}`;
      } catch {
        for (const z of fresh) z.hold = 'Strike did not run. Read it before clearing.';
        strikeNote = ` · strike failed: ${fresh.length} held on this device`;
      }
    }
    wire.local = {
      title: prot ? `${label} (protected)` : page.title,
      excerpt: page.text.slice(0, 700),
      locked: [...new Set(locked)],
      struck,
      where: r.where,
      ms: r.ms,
      at: Date.now(),
      prot,
    };
    ($('protect') as HTMLInputElement).checked = false;
    await save();
    status(
      `${x.claims?.length ?? 0} ${lensWord('claim')}s from ${prot ? label : 'this page'} · ${r.where === 'on_device' ? 'on-device' : 'cloud'} ${r.ms} ms${strikeNote}`,
      fresh.some(z => z.hold) ? 'err' : 'ok',
    );
    render();
  } catch (e: any) {
    status(e?.message ?? String(e), 'err');
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- audit (cloud, scrubbed only) ---------------- */

function wirePayload() {
  // claims held for review never leave the device
  const s = scrubArc({ ...arc, nodes: arc.nodes.filter(n => !n.hold) }, vault);
  const compact = {
    lens: s.lens,
    sources: s.sources.map(x => ({ id: x.id, label: x.label, url: x.url ?? undefined, protected: x.protected || undefined })),
    nodes: s.nodes.map(n => ({ id: n.id, src: n.sourceId, kind: n.kind, date: n.date, text: n.text, why: n.why ? scrubText(n.why, vault) : undefined })),
  };
  return { scrubbed: s, json: JSON.stringify(compact, null, 1) };
}

async function audit() {
  const btn = $('audit') as HTMLButtonElement;
  btn.disabled = true;
  const { json } = wirePayload();
  try {
    preflight(json, vault);
  } catch (e) {
    if (e instanceof AirlockBreach) {
      wire.cloud = { payload: '[withheld]', bytes: 0, ms: 0, at: Date.now(), ok: false, blocked: e.leaks, where: 'none' };
      await save();
      status(`Airlock held the request: ${e.leaks.join(', ')}`, 'err');
      view = 'wire';
      render();
      btn.disabled = false;
      return;
    }
    throw e;
  }
  if (!navigator.onLine) {
    status('Offline. Capture keeps working on-device; audit when you reconnect.', 'err');
    btn.disabled = false;
    return;
  }
  status('Auditing the scrubbed trail in the cloud…');
  try {
    const r = await synthesize(json, arc.lens);
    const v = r.value as Partial<Synthesis>;
    const ids = new Set(arc.nodes.map(n => n.id));
    arc.synthesis = {
      headline: v.headline ?? '',
      chapters: (v.chapters ?? []).map(c => ({ title: c.title, nodeIds: (c.nodeIds ?? []).filter(i => ids.has(i)) })),
      contradictions: (v.contradictions ?? []).filter(c => ids.has(c.a) && ids.has(c.b)),
      gaps: v.gaps ?? [],
      next: v.next ?? [],
      deadEnds: (v.deadEnds ?? []).filter(i => ids.has(i)),
      at: Date.now(),
    };
    wire.cloud = { payload: json, bytes: new Blob([json]).size, ms: r.ms, at: Date.now(), ok: true, where: r.where };
    await save();
    status(`Audit done · ${arc.synthesis.contradictions.length} contradiction(s) · ${r.ms} ms`, 'ok');
    view = 'arc';
    render();
  } catch (e: any) {
    status('Cloud audit failed: ' + (e?.message ?? e), 'err');
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- corroborate (cloud + Google Search, scrubbed claims only) ---------------- */

/** Run f over items with at most `n` in flight, keeping order. */
async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await f(items[i]);
      }
    }),
  );
  return out;
}

/** True when, with only names aliased, the claim is still about an event rather than a protected person. */
function aboutEvent(n: ArcNode) {
  const namesOnly = vault.filter(v => v.kind !== 'trait').map(v => ({ ...v }));
  return !!searchable(scrubText(n.text, namesOnly));
}

/** Claims that rest on a protected source and have not been checked yet. */
function needsCheck() {
  const prot = new Set(arc.sources.filter(s => s.protected).map(s => s.id));
  return arc.nodes
    .filter(n => prot.has(n.sourceId) && n.kind !== 'deadend' && !n.check && !n.hold && !n.checkErr)
    .filter(n => aboutEvent(n) && searchable(scrubText(n.text, vault)))
    .slice(0, 5);
}

async function checkNodes(nodes: ArcNode[]) {
  const held = nodes.filter(n => n.hold);
  if (held.length) return status(`${held.map(n => n.id).join(', ')} held for review. Clear ${held.length > 1 ? 'them' : 'it'} first.`, 'err');
  if (!nodes.length) return status('Every claim from a protected source has been checked.', 'ok');
  if (!navigator.onLine) return status('Offline. Corroboration needs the web.', 'err');
  const btn = $('corroborate') as HTMLButtonElement;
  btn.disabled = true;
  let done = 0;
  status(`Searching the public web for ${nodes.length} claim(s)…`);
  // public pages already in the trail tell the search which organisation "the firm" is; they carry no source material
  const context = arc.sources.filter(s => !s.protected).map(s => scrubText(s.title, vault)).slice(0, 4);
  try {
    const results = await pool(
      nodes,
      2,
      async n => {
        // the search sees the event, never the person: attribution is dropped, and claims about a protected
        // person are not searched at all, since that would be an attempt to find out who they are
        // judged with names only: a struck description still points at the person it replaced
        if (!aboutEvent(n)) return { n, err: 'About a protected person, so Webb does not search it.' };
        const claim = searchable(scrubText(n.text, vault));
        if (!claim) return { n, err: 'About a protected person, so Webb does not search it.' };
        const d = n.date ? scrubText(n.date, vault) : undefined;
        const date = d && !/\[[A-Z]+_[A-Z0-9]+\]/.test(d) ? d : undefined;
        // the exact prompt is preflighted, so the search can never carry a protected string
        try {
          preflight(corroboratePrompt(claim, date, context), vault);
        } catch (e) {
          return { n, err: e instanceof AirlockBreach ? `held: ${e.leaks.join(', ')}` : String(e) };
        }
        try {
          const c = await corroborate(claim, date, context);
          status(`Searching the public web… ${++done}/${nodes.length}`);
          return { n, c };
        } catch (e: any) {
          return { n, err: e?.message ?? String(e) };
        }
      },
    );
    let contra = 0;
    const fresh: NonNullable<Wire['searches']> = [];
    for (const r of results) {
      const node = arc.nodes.find(x => x.id === r.n.id);
      if (!node) continue;
      if (!('c' in r) || !r.c) {
        node.checkErr = 'err' in r ? String(r.err) : 'failed';
        continue;
      }
      delete node.checkErr;
      const { sent, ...keep } = r.c;
      const entryPoint = r.c.entryPoint;
      node.check = keep;
      if (r.c.verdict === 'contradicted') contra++;
      fresh.push({ id: node.id, sent, queries: r.c.queries, sources: r.c.sources, ms: r.c.ms, verdict: r.c.verdict, entryPoint });
    }
    // newest first, older searches kept so a per-claim check does not erase the run before it
    wire.searches = [...fresh, ...(wire.searches ?? []).filter(o => !fresh.some(f => f.id === o.id))].slice(0, 12);
    const errs = results.filter(r => 'err' in r && r.err);
    await save();
    status(
      `Checked ${results.length - errs.length} claim(s) against the web · ${contra} contradicted${errs.length ? ` · ${errs.length} failed` : ''}`,
      errs.length ? 'err' : 'ok',
    );
    render();
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- publish ---------------- */

async function doPublish() {
  const btn = $('publish') as HTMLButtonElement;
  btn.disabled = true;
  try {
    const { scrubbed } = wirePayload();
    const syn = arc.synthesis
      ? {
          ...arc.synthesis,
          headline: scrubText(arc.synthesis.headline, vault),
          chapters: arc.synthesis.chapters.map(c => ({ ...c, title: scrubText(c.title, vault) })),
          contradictions: arc.synthesis.contradictions.map(c => ({ ...c, why: scrubText(c.why, vault) })),
          gaps: arc.synthesis.gaps.map(g => scrubText(g, vault)),
          next: arc.synthesis.next.map(g => scrubText(g, vault)),
        }
      : null;
    const title = (($('title') as HTMLInputElement).value || 'Untitled investigation').slice(0, 120);
    const d: Dossier = {
      v: 1,
      title: scrubText(title, vault),
      lens: scrubbed.lens,
      sources: scrubbed.sources,
      nodes: scrubbed.nodes.map(n => ({
        ...n,
        why: n.why ? scrubText(n.why, vault) : undefined,
        check: n.check ? { ...n.check, note: scrubText(n.check.note, vault) } : undefined,
      })),
      synthesis: syn,
      createdAt: Date.now(),
    };
    const payload = JSON.stringify(d);
    // every vault name is checked across the whole dossier
    preflight(payload, vault, { contacts: false });
    // contact patterns skip what Google served (search-suggestion markup, redirect links): it never held our text
    const ours = JSON.stringify({
      ...d,
      nodes: d.nodes.map(n => (n.check ? { ...n, check: { ...n.check, entryPoint: undefined, sources: n.check.sources.map(s => s.title) } } : n)),
    });
    preflight(ours, vault);
    status('Publishing the scrubbed dossier…');
    const id = await publish(d);
    links.unshift({ id, at: Date.now() });
    links = links.slice(0, 20);
    wire.cloud = { payload: JSON.stringify(d, null, 1), bytes: new Blob([payload]).size, ms: 0, at: Date.now(), ok: true, where: 'firestore' };
    await save();
    const url = `${VIEWER_ORIGIN}/d/${id}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {}
    status('Dossier published. Link copied.', 'ok');
    chrome.tabs.create({ url });
    render();
  } catch (e: any) {
    status(e instanceof AirlockBreach ? `Airlock held the dossier: ${e.leaks.join(', ')}` : 'Publish failed: ' + (e?.message ?? e), 'err');
  } finally {
    btn.disabled = false;
  }
}

function doExport() {
  const title = ($('title') as HTMLInputElement).value || 'Investigation';
  const md = brief(title, { sources: arc.sources.map(s => ({ ...s, url: s.protected ? null : s.url })), nodes: arc.nodes, synthesis: arc.synthesis }, s =>
    rehydrate(s, vault),
  );
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = title.replace(/[^\w-]+/g, '_') + '_brief.md';
  a.click();
  status('Brief saved with real names. It stays on your machine.', 'ok');
}

/* ---------------- dead-end guard ---------------- */

async function pushGuard() {
  // a term only guards if no live claim uses it; otherwise the whole story would trip the alarm
  const live = arc.nodes.filter(n => n.kind !== 'deadend').map(n => n.text.toLowerCase()).join(' | ');
  const dead = arc.nodes
    .filter(n => n.kind === 'deadend')
    .map(n => ({
      id: n.id,
      why: n.why ?? '',
      at: n.at,
      text: n.text,
      url: arc.sources.find(s => s.id === n.sourceId)?.url ?? '',
      terms: deadTerms(n.text).filter(t => !live.includes(t.toLowerCase())),
    }));
  await chrome.storage.local.set({ dead });
}

async function checkGuard() {
  const banner = $('guard');
  try {
    const { dead = [] } = (await chrome.storage.local.get('dead')) as { dead?: DeadFp[] };
    if (!dead.length) return (banner.hidden = true);
    const page = await readTab();
    const hit = matchDead(dead, page.url, page.title + '\n' + page.text);
    if (!hit) return (banner.hidden = true);
    banner.replaceChildren(
      h('b', {}, 'You ruled this out. '),
      h('span', {}, `${hit.node.id} on ${fmtTime(hit.node.at)}: `),
      rich(hit.node.why || hit.node.text, { mode: 'local', vault }),
      hit.term ? h('span', { class: 'term' }, ` (matched “${hit.term}”)`) : '',
    );
    banner.hidden = false;
  } catch {
    banner.hidden = true;
  }
}

/* ---------------- boot ---------------- */

async function boot() {
  await loadState();
  nanoStatus().then(s => {
    nano = s;
    renderBadges();
  });
  const title = $('title') as HTMLInputElement;
  title.value = String((await chrome.storage.local.get('title')).title ?? '');
  title.oninput = () => chrome.storage.local.set({ title: title.value });
  $('capture').onclick = capture;
  $('audit').onclick = audit;
  $('publish').onclick = doPublish;
  $('export').onclick = doExport;
  $('corroborate').onclick = () => checkNodes(needsCheck());
  $('lens').onclick = async () => {
    arc.lens = arc.lens === 'investigation' ? 'work' : 'investigation';
    await save();
    render();
  };
  $('nano').onclick = async () => {
    if (nano === 'downloadable' || nano === 'downloading') {
      status('Downloading Gemini Nano…');
      try {
        await warmNano(p => status(`Downloading Gemini Nano… ${Math.round(p * 100)}%`));
      } catch (e: any) {
        status(e?.message ?? String(e), 'err');
      }
      nano = await nanoStatus();
      render();
    }
  };
  $('reset').onclick = async () => {
    if (!confirm('Clear this trail and the vault from this browser?')) return;
    arc = { lens: arc.lens, sources: [], nodes: [] };
    vault = [];
    wire = {};
    await save();
    await pushGuard();
    render();
  };
  for (const t of ['arc', 'wire', 'vault'] as const)
    $('tab-' + t).onclick = () => {
      view = t;
      render();
    };
  chrome.tabs.onActivated.addListener(() => setTimeout(checkGuard, 150));
  chrome.tabs.onUpdated.addListener((_id, info) => info.status === 'complete' && setTimeout(checkGuard, 150));
  window.addEventListener('online', () => status('Back online.', 'ok'));
  window.addEventListener('offline', () => status('Offline. Nano keeps capturing on this device.', ''));
  render();
  checkGuard();
}

boot();
