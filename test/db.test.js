// The browser can close an IndexedDB connection under the extension. Storage must recover from it
// without a reload.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { tx } from '../src/agent/db.js';

test('storage works again after the browser closes its connection', async () => {
  const connections = [];
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => {
    const req = open(...args);
    req.addEventListener('success', () => connections.push(req.result));
    return req;
  };
  await tx('drafts', 'readwrite', (s) => s.put({ id: 'd1' }));
  connections.at(-1).close(); // like a forced close whose event has not arrived yet
  await tx('drafts', 'readwrite', (s) => s.put({ id: 'd2' }));
  assert.deepEqual((await tx('drafts', 'readonly', (s) => s.getAll())).map((d) => d.id), ['d1', 'd2']);
  assert.equal(connections.length, 2, 'opened again once, then reused');
});
