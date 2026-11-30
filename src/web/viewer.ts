import '../shared/style.css';
import './viewer.css';
import type { Dossier } from '../shared/types';
import { load } from '../shared/store';
import { renderArc, h, fmtTime, rich, safeHref } from '../shared/render';
import { ask, nanoStatus } from '../shared/ai';

const app = document.getElementById('app')!;
const id = location.pathname.match(/^\/d\/([0-9a-f]{32})\/?$/)?.[1] ?? new URLSearchParams(location.search).get('d');

function landing() {
  app.append(
    h(
      'div',
      { class: 'landing' },
      h('h1', {}, 'Webb', h('i', {}, '.')),
      h('p', { class: 'dek' }, 'A research partner for reporters that keeps every protected source on the reporter’s own device.'),
      h(
        'ol',
        { class: 'how' },
        h('li', {}, h('b', {}, 'Read locally. '), 'Gemini Nano, inside Chrome, reads each page and pulls out the claims. Pages marked protected never leave the browser.'),
        h('li', {}, h('b', {}, 'Lock names. '), 'Sources, emails and numbers become aliases like [SOURCE_A]. A preflight check blocks any request that still carries one.'),
        h('li', {}, h('b', {}, 'Audit in the cloud. '), 'Gemini in Firebase AI Logic sees only the scrubbed trail. It finds contradictions, gaps and next checks.'),
        h('li', {}, h('b', {}, 'Share the dossier. '), 'Editors read it here. The bars stay black, because the names were never sent.'),
      ),
      h('p', { class: 'fine' }, 'Open a dossier link from the Webb extension to read one.'),
    ),
  );
}

function suggestions(d: Dossier): string[] {
  const s: string[] = [];
  const c = d.synthesis?.contradictions[0];
  if (c) s.push(`Which public record would settle ${c.a} versus ${c.b}?`);
  const g = d.synthesis?.gaps[0];
  if (g) s.push(`How would we prove this: ${g.replace(/\.$/, '')}?`);
  const prot = d.sources.find(x => x.protected);
  if (prot) s.push(`What in this trail rests only on ${prot.label}?`);
  s.push('What is the strongest unproven link?');
  return s.slice(0, 4);
}

async function show(d: Dossier) {
  document.title = `${d.title.replace(/\[[A-Z]+_[A-Z0-9]+\]/g, '███')} · Webb`;
  const prot = d.sources.filter(s => s.protected).length;
  const aliases = new Set(JSON.stringify(d).match(/\[[A-Z]+_[A-Z0-9]+\]/g) ?? []);
  const arcEl = h('div', { class: 'arc' });
  const answers = h('div', { class: 'answers' });
  const q = h('input', { class: 'q', placeholder: 'Ask about this dossier', maxlength: '300' }) as HTMLInputElement;
  const nano = await nanoStatus().catch(() => 'missing');
  const trail = JSON.stringify({ sources: d.sources, nodes: d.nodes, synthesis: d.synthesis });

  async function go(question: string) {
    if (!question.trim()) return;
    const item = h('div', { class: 'qa' }, h('p', { class: 'qq' }, rich(question, { mode: 'remote' })), h('p', { class: 'aa pending' }, 'Thinking…'));
    answers.prepend(item);
    try {
      const r = await ask(question, trail);
      const a = item.querySelector('.aa')!;
      a.className = 'aa';
      a.replaceChildren(rich(r.value, { mode: 'remote' }));
      item.append(
        h('span', { class: 'badge ' + (r.where === 'on_device' ? 'dev' : 'cloud') }, `${r.where === 'on_device' ? 'answered on this device' : 'answered in the cloud'} · ${r.ms} ms`),
      );
    } catch (e: any) {
      item.querySelector('.aa')!.textContent = 'Could not answer: ' + (e?.message ?? e);
    }
  }

  app.append(
    h(
      'div',
      { class: 'page' },
      h(
        'header',
        { class: 'top' },
        h('a', { href: '/', class: 'brand' }, 'Webb', h('i', {}, '.')),
        h('span', { class: 'stamp' }, d.lens === 'work' ? 'Work arc' : 'Dossier', ' · ', fmtTime(d.createdAt)),
      ),
      h('h1', { class: 'title' }, rich(d.title, { mode: 'remote' })),
      h(
        'p',
        { class: 'facts' },
        `${d.sources.length} sources · ${d.nodes.length} claims · `,
        h('b', {}, `${aliases.size} identities locked on the reporter’s device`),
        prot ? ` · ${prot} protected document${prot > 1 ? 's' : ''} never uploaded` : '',
      ),
      h(
        'div',
        { class: 'grid' },
        arcEl,
        h(
          'aside',
          { class: 'desk' },
          h('h2', {}, 'Briefing desk'),
          h(
            'p',
            { class: 'deskline' },
            nano === 'available'
              ? 'Gemini Nano answers on this device when it can.'
              : 'Answers come from Firebase AI Logic in the cloud. In Chrome with Gemini Nano, they run on the device.',
          ),
          h('div', { class: 'chips' }, ...suggestions(d).map(s => h('button', { class: 'chip', onclick: () => go(s) }, rich(s, { mode: 'remote' })))),
          h('form', { onsubmit: (e: Event) => (e.preventDefault(), go(q.value), (q.value = '')) }, q, h('button', { class: 'btn primary' }, 'Ask')),
          answers,
          h(
            'div',
            { class: 'sources' },
            h('h3', {}, 'Sources'),
            h(
              'ol',
              {},
              ...d.sources.map(s =>
                h(
                  'li',
                  {},
                  h('span', { class: 'sid' }, s.id),
                  safeHref(s.url)
                    ? h('a', { href: safeHref(s.url), target: '_blank', rel: 'noopener noreferrer' }, rich(s.label, { mode: 'remote' }))
                    : h('span', {}, rich(s.label, { mode: 'remote' }), ' ', h('em', {}, 'protected, never uploaded')),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  renderArc(arcEl, d, { mode: 'remote' });
}

(async () => {
  if (!id) return landing();
  app.append(h('p', { class: 'loading' }, 'Opening dossier…'));
  try {
    const d = await load(id);
    app.replaceChildren();
    if (!d) return void app.append(h('p', { class: 'loading' }, 'No dossier at this address.'));
    await show(d);
  } catch (e: any) {
    app.replaceChildren(h('p', { class: 'loading' }, 'Could not open this dossier. ' + (e?.message ?? '')));
  }
})();
