import assert from 'node:assert/strict';
import { lock, lockTrait, scrubArc, scrubText, preflight, rehydrate, isProtectedUrl, AirlockBreach } from '../src/shared/airlock.ts';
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
  assert.equal(scrubText('Lucia, the records clerk since 2011, said so.', v), 'a former employee, said so.');
});

t('tiny spans are refused', () => {
  const v: VaultEntry[] = [];
  assert.equal(lockTrait(v, 'the', 'x'), null);
});

console.log(`${pass} passed`);
