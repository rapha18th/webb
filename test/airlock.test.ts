import assert from 'node:assert/strict';
import { lock, lockTrait, locateSpan, safeGeneral, urlCarries, searchable, strikeByRule, traitCore, traitCores, scrubArc, scrubText, preflight, rehydrate, isProtectedUrl, AirlockBreach } from '../src/shared/airlock.ts';
import type { Arc, VaultEntry } from '../src/shared/types.ts';

let pass = 0;
function t(name: string, fn: () => void) {
  fn();
  pass++;
  console.log('ok', name);
}

t('protected urls', () => {
  assert.ok(isProtectedUrl('file:///C:/memo.html'));
  assert.ok(isProtectedUrl('http://localhost:5173/x'));
  assert.ok(isProtectedUrl('https://mail.google.com/mail/u/0'));
  assert.ok(!isProtectedUrl('https://www.icij.org/investigations/panama-papers/'));
});

t('full name, surname and first name all scrub', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  const s = scrubText('Lucia Arbelaez said it. Later Arbelaez repeated it; Lucia was sure. LUCIA ARBELAEZ.', v);
  assert.ok(!/lucia|arbelaez/i.test(s), s);
  assert.equal((s.match(/\[SOURCE_A]/g) ?? []).length, 4);
});

t('contacts are caught without being in the vault', () => {
  const v: VaultEntry[] = [];
  const s = scrubText('Write to l.arbelaez@protonmail.com or call +507 6612 4410 before 2018-03-14.', v);
  assert.ok(!s.includes('@'), s);
  assert.ok(!s.includes('6612'), s);
  assert.ok(s.includes('2018-03-14'), 'dates survive');
  assert.equal(v.filter(x => x.kind === 'contact').length, 2);
});

t('names inside words are left alone', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Anna Ross', 'source');
  assert.equal(scrubText('Rossiter and Annapolis', v), 'Rossiter and Annapolis');
});

t('arc scrub hides protected urls and titles', () => {
  const v: VaultEntry[] = [];
  const arc: Arc = {
    lens: 'investigation',
    sources: [
      { id: 's1', url: 'file:///C:/Users/me/memo.html', title: 'Memo from Lucia Arbelaez', protected: true, capturedAt: 1, label: lock(v, 'Memo from Lucia Arbelaez', 'document').alias },
      { id: 's2', url: 'https://example.org/a', title: 'Public page', protected: false, capturedAt: 2, label: 'Public page' },
    ],
    nodes: [{ id: 'n1', sourceId: 's1', kind: 'claim', text: 'Lucia Arbelaez says the files moved in January 2018.', date: 'January 2018', at: 1 }],
  };
  lock(v, 'Lucia Arbelaez', 'source');
  const out = JSON.stringify(scrubArc(arc, v));
  assert.ok(!/lucia|arbelaez|file:|memo from/i.test(out), out);
  preflight(out, v);
});

t('preflight blocks a leak', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  assert.throws(() => preflight('{"text":"per arbelaez"}', v), AirlockBreach);
  assert.throws(() => preflight('{"text":"x@y.com"}', v), AirlockBreach);
  preflight('{"text":"per [SOURCE_A]"}', v);
});

t('rehydrate restores names locally', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  assert.equal(rehydrate('[SOURCE_A] contradicts the filing', v), 'Lucia Arbelaez contradicts the filing');
});


t('an email holding a vaulted name becomes one alias', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  const s = scrubText('Contact l.arbelaez.notes@protonmail.com now', v);
  assert.match(s, /^Contact \[CONTACT_1\] now$/);
});
t('timestamps are not phone numbers, but phone strings still are', () => {
  preflight(JSON.stringify({ createdAt: 1796038072962, n: [{ at: 1796038072962 }] }), []);
  assert.throws(() => preflight(JSON.stringify({ t: 'call 1796038072962' }), []), AirlockBreach);
});
t('a struck trait leaves as its generalisation and preflight guards it', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  lockTrait(v, 'worked in the records room of the Panama City office from 2011', 'worked at the firm');
  const s = scrubText('Lucia Arbelaez worked in the records room of the Panama City office from 2011 until the end.', v);
  assert.equal(s, '[SOURCE_A] worked at the firm until the end.');
  preflight(JSON.stringify({ t: s }), v);
  assert.throws(() => preflight('{"t":"she Worked in the Records Room of the Panama City office from 2011"}', v), AirlockBreach);
});

t('a trait that contains a name is replaced whole', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  lockTrait(v, 'Lucia, the records clerk since 2011', 'a former employee');
  assert.equal(scrubText('Lucia, the records clerk since 2011, said so.', v), 'A former employee, said so.');
});

t('tiny spans are refused', () => {
  const v: VaultEntry[] = [];
  assert.equal(lockTrait(v, 'the', 'x'), null);
});

/* regressions from the adversarial review */

t('short surnames and split names are locked and guarded', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Grace Kim', 'source');
  assert.equal(scrubText('Ms Kim confirmed it', v), 'Ms [SOURCE_A] confirmed it');
  assert.equal(scrubText('Grace\nKim said', v), '[SOURCE_A] said');
  assert.equal(scrubText('Grace Kim said', v), '[SOURCE_A] said');
  assert.throws(() => preflight(JSON.stringify({ t: 'Grace\nKim' }), v), AirlockBreach);
  assert.throws(() => preflight('{"t":"Ms Kim"}', v), AirlockBreach);
  assert.equal(scrubText('Kimberley Road', v), 'Kimberley Road', 'parts inside longer words are left alone');
});

t('particles are not needles', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Ana de la Cruz', 'source');
  assert.equal(scrubText('the house of la familia de Cruz', v), 'the house of la familia de [SOURCE_A]');
});

t('a url carrying a name run together is withheld and blocked', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Jane Doe', 'source');
  assert.ok(urlCarries('https://www.linkedin.com/in/janedoe', v));
  assert.ok(urlCarries('https://x.com/jane_doe', v));
  assert.ok(!urlCarries('https://www.icij.org/investigations/panama-papers/', v));
  const arc: Arc = {
    lens: 'investigation',
    sources: [{ id: 's1', url: 'https://www.linkedin.com/in/janedoe', title: 'Jane Doe | LinkedIn', protected: false, capturedAt: 1, label: 'x' }],
    nodes: [],
  };
  const out = scrubArc(arc, v);
  assert.equal(out.sources[0].url, null);
  assert.equal(out.sources[0].label, '[SOURCE_A] | LinkedIn');
  assert.throws(() => preflight('{"url":"https://www.linkedin.com/in/janedoe"}', v), AirlockBreach);
});

t('a trait holding a phone number is replaced whole', () => {
  const v: VaultEntry[] = [];
  lockTrait(v, 'the clerk on extension +507 6612 4410', 'a staff member');
  assert.equal(scrubText('Ask the clerk on extension +507 6612 4410 today', v), 'Ask a staff member today');
});

t("Nano's span is found despite case, quotes and spacing, and only the claim's own text is locked", () => {
  const claim = 'She was the Records Clerk  from 2011 until the end.';
  assert.equal(locateSpan(claim, '"the records clerk from 2011,"'), 'the Records Clerk  from 2011');
  assert.equal(locateSpan(claim, 'the archivist from 2011'), null);
});

t("Nano's generalisation cannot repeat the detail", () => {
  assert.equal(safeGeneral('the records clerk from 2011', 'a former employee'), 'a former employee');
  assert.equal(safeGeneral('the records clerk from 2011', 'a clerk since 2011'), 'a person with inside knowledge');
  assert.equal(safeGeneral('the Panama City records clerk', 'someone in Panama'), 'a person with inside knowledge');
  assert.equal(safeGeneral('the clerk', 'a very long description of a person'), 'a person with inside knowledge');
});

t('the web search never sees a protected person, and never searches a claim about one', () => {
  assert.equal(
    searchable('According to [SOURCE_A], the Panama City office locked its doors for good on 31 January 2018.'),
    'The Panama City office locked its doors for good on 31 January 2018.',
  );
  assert.equal(searchable('[SOURCE_A] says that 40 boxes left on 29 January 2018.'), '40 boxes left on 29 January 2018.');
  assert.equal(searchable('The boxes left on 29 January 2018, said [SOURCE_A].'), 'The boxes left on 29 January 2018');
  assert.equal(searchable('[SOURCE_A] worked at the firm until the end.'), null);
  assert.equal(searchable('The office paid [PERSON_2] a bonus in 2017.'), null);
});

t('code strikes tenure in claims about the source, whatever Nano missed', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  lockTrait(v, 'Lucia Arbelaez worked in the records room of the Panama City office', 'a staff member');
  const claim = 'Lucia Arbelaez worked in the records room of the Panama City office from 2011 until the end.';
  assert.deepEqual(strikeByRule(claim, v), ['from 2011 until the end']);
  assert.equal(scrubText(claim, v), 'A staff member for some time.');
  assert.deepEqual(strikeByRule('The office closed on 31 January 2018, after operating since 1977.', v), [], 'claims not about the source keep their dates');
});

t('the core of a struck description is locked too, everywhere it travels', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  lockTrait(v, 'the records room of the Panama City office', 'a section of the office');
  const s = scrubText('The records room kept a paper log of every box that left the building.', v);
  assert.equal(s, 'A section of the office kept a paper log of every box that left the building.');
  assert.throws(() => preflight('{"t":"the records room kept a log"}', v), AirlockBreach);
  assert.equal(traitCore('the night-shift dispatcher since 2009'), 'night-shift dispatcher');
  assert.equal(traitCore('the clerk'), null);
});

t('a replacement that repeats the detail is refused, and verb-led spans still lock their core', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  const span = 'worked in the records room of the Panama City office from 2011 until the end';
  assert.equal(safeGeneral(span, 'worked in the records room'), 'a person with inside knowledge');
  lockTrait(v, span, 'worked in the records room');
  assert.ok(v.some(x => x.real === 'records room'));
  const s = scrubText('The records room kept a paper log.', v);
  assert.ok(!/records room/i.test(s), s);
  assert.deepEqual(traitCores(span), ['records room']);
});

t('Strike never takes names or what the claim is about', () => {
  const v: VaultEntry[] = [];
  lock(v, 'Lucia Arbelaez', 'source');
  assert.equal(lockTrait(v, 'Panama City office', 'a location'), null);
  assert.equal(lockTrait(v, 'Mossack Fonseca', 'a firm'), null);
  assert.equal(lockTrait(v, 'Lucia Arbelaez', 'someone'), null);
  assert.ok(lockTrait(v, 'worked in the records room', 'worked at the firm'));
});

console.log(`${pass} passed`);
