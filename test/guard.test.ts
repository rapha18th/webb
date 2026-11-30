import assert from 'node:assert/strict';
import { deadTerms, matchDead } from '../src/ext/guard.ts';

const why = 'Registry shows no link';
const text = 'Brightwater Holdings Ltd moved the boxes for Mossack Fonseca in January 2018.';
const terms = deadTerms(text);
assert.ok(terms.includes('Brightwater Holdings Ltd'), JSON.stringify(terms));
assert.ok(!terms.includes('January'), 'months are skipped');
const dead = [{ id: 'n4', why, at: 1, text, url: 'https://example.org/a?x=1', terms }];
assert.equal(matchDead(dead, 'https://www.example.org/a/', '')?.node.id, 'n4', 'same page, other query');
assert.equal(matchDead(dead, 'https://news.example/b', 'A profile of Brightwater Holdings Ltd and its owners')?.term, 'Brightwater Holdings Ltd');
assert.equal(matchDead(dead, 'https://news.example/c', 'Nothing related here'), null);
console.log('guard: 4 passed');
