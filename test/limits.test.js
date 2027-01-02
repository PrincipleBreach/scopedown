// What new scope notifies the hunter, and what a page may store as those filters.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPreferences, cleanScopeNotify, notifies } from '../src/agent/limits.js';

const asset = (o) => ({ kind: 'added', platform: 'hackerone', program: 'gitlab', category: 'web', bounty: true, in_scope: true, ...o });
const program = { kind: 'program_added', platform: 'bugcrowd', program: 'tesla', category: undefined, bounty: undefined };

test('scope notifications follow the filters, and a muted program never notifies', () => {
  assert.ok(notifies({}, asset()), 'no filters: everything notifies');

  const bounty = { scopeNotify: { bountyOnly: true } };
  assert.ok(notifies(bounty, asset()));
  assert.ok(!notifies(bounty, asset({ bounty: false })));
  assert.ok(!notifies(bounty, asset({ bounty: undefined })), 'unknown bounty eligibility is not bounty-eligible');
  assert.ok(notifies(bounty, program), 'a new program notifies whatever it pays');

  const types = { scopeNotify: { types: ['api', 'wildcard'] } };
  assert.ok(notifies(types, asset({ category: 'api' })));
  assert.ok(!notifies(types, asset({ category: 'web' })));
  assert.ok(notifies(types, program), 'a new program notifies whatever it holds');

  const muted = { scopeNotify: { muted: ['hackerone:gitlab', 'bugcrowd:tesla'] } };
  assert.ok(!notifies(muted, asset()));
  assert.ok(!notifies(muted, program), 'muting covers new programs too');
  assert.ok(notifies(muted, asset({ program: 'github' })));
  assert.ok(notifies(muted, asset({ platform: 'bugcrowd' })), 'a handle is muted on its own platform only');
});

test('scope notification filters from a page are checked field by field', () => {
  assert.deepEqual(cleanScopeNotify({ types: ['web', 'web', 'api'], muted: ['hackerone:gitlab', 'hackerone:gitlab'] }), { types: ['web', 'api'], muted: ['hackerone:gitlab'] });
  assert.deepEqual(cleanScopeNotify({ bountyOnly: false }), { bountyOnly: false });
  assert.deepEqual(cleanScopeNotify({ types: [] }), { types: [] }, 'an empty list means every type');
  assert.throws(() => cleanScopeNotify({ bountyOnly: 'yes' }), /true or false/);
  assert.throws(() => cleanScopeNotify({ types: ['web', 'everything'] }), /asset types from/);
  assert.throws(() => cleanScopeNotify({ muted: ['gitlab'] }), /platform:handle/);
  assert.throws(() => cleanScopeNotify({ muted: ['hackerone:git lab'] }), /platform:handle/);
  assert.throws(() => cleanScopeNotify({ muted: Array.from({ length: 501 }, (_, i) => `hackerone:p${i}`) }), /platform:handle/, 'the list is bounded');
  assert.throws(() => cleanScopeNotify({ autoSubmit: ['hackerone:x'] }), /takes bountyOnly, types and muted/);
  assert.throws(() => cleanPreferences({ scopeNotify: { types: 'web' } }), /asset types from/, 'settings:preferences checks it the same way');
});
