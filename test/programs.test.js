// Bugcrowd list_programs, run for real (operation, adapter, runner) against a fake Bugcrowd that
// serves engagements.json the way the site does: by access and category ("" is every category),
// 24 to a page, searched and sorted on its side. What matters: every engagement the user can
// submit to appears once, across both lists, and each row reads like a HackerOne row.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = {};
const DAY = 86_400_000;
const when = (ms) => new Date(Date.now() + ms).toISOString();

// --- a fake Bugcrowd -----------------------------------------------------------------------
const bc = { engagements: [], asked: [] };
const money = (min, max) => ({ summary: `${min} - ${max}`, hint: null, minReward: min, maxReward: max, compensationSummary: null, compensationHint: null });
const POINTS_RANGE = { summary: 'Points - $3,000', hint: 'Up to $5,000', minReward: 'Points', maxReward: '$3,000', compensationSummary: 'Up to $5,000', compensationHint: 'max reward' };
const POINTS_ONLY = { summary: 'Points', hint: null, minReward: 'Points', maxReward: 'Points', compensationSummary: null, compensationHint: null };
const TYPE = { bug_bounty: { label: 'Bug Bounty', iconVariant: 'bug-bounty' }, vdp: { label: 'Vulnerability Disclosure', iconVariant: 'vdp' }, pentest: { label: 'Pen Test', iconVariant: 'pen-test' } };

// invited: an accepted invitation, listed under access=invite_only.
function engagement(code, { category = 'bug_bounty', isPrivate = false, invited = isPrivate, rewardSummary, ...rest } = {}) {
  bc.engagements.push({
    code, category, invited,
    name: `${code.replace(/-/g, ' ')} engagement`,
    briefUrl: `/engagements/${code}`,
    rewardSummary: rewardSummary === undefined ? (category === 'vdp' ? null : money('$100', '$5,000')) : rewardSummary,
    isDemo: false, isBanned: false, accessStatus: 'open', endsAt: null,
    productEngagementType: TYPE[category], isPrivate,
    ...rest,
  });
}

function bcAnswer(path) {
  const url = new URL(path, 'https://bugcrowd.com');
  bc.asked.push(url.search);
  if (url.pathname !== '/engagements.json') throw new Error(`unexpected Bugcrowd request ${path}`);
  const q = url.searchParams;
  const access = q.get('access');
  const category = q.get('category') || '';
  const search = (q.get('search') || '').toLowerCase();
  let list = bc.engagements
    .filter((e) => (access === 'invite_only' ? e.invited : access === 'open' ? !e.isPrivate : false))
    .filter((e) => !category || e.category === category)
    .filter((e) => !search || `${e.name} ${e.code}`.toLowerCase().includes(search));
  if (q.get('sort_by') === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  const page = Number(q.get('page'));
  const strip = ({ code, category: _c, invited, ...e }) => e;
  return { engagements: list.slice((page - 1) * 24, page * 24).map(strip), paginationMeta: { totalCount: list.length, limit: 24 } };
}

globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '9.9.9' }), getURL: (p) => `chrome-extension://test/${p}` },
  permissions: { contains: async () => true },
  storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) } },
  tabs: {
    query: async ({ url }) => [{ id: 2, status: 'complete', url: url.replace('/*', '/robots.txt') }],
    create: async (o) => ({ id: 9, ...o }),
    get: async (id) => ({ id, status: 'complete' }),
    onUpdated: { addListener() {}, removeListener() {} },
    remove: async () => {},
  },
  scripting: {
    async executeScript({ func, args }) {
      assert.equal(func.name, 'pageRequest');
      const one = (req) => ({ status: 200, url: `https://bugcrowd.com${req.path}`, body: bcAnswer(req.path) });
      return [{ result: Array.isArray(args[0]) ? args[0].map(one) : one(args[0]) }];
    },
  },
};

const { createOps } = await import('../src/agent/ops.js');
const dispatch = createOps({ build: async () => ({}) });

// Accepted invitations: 22 private bug bounties, a private VDP, a private pen test, and a public
// engagement the user also joined (listed in both). 25 rows, so invitations span two pages.
for (let i = 0; i < 22; i++) engagement(`private-bb-${String(i).padStart(2, '0')}`, { isPrivate: true });
engagement('private-vdp', { category: 'vdp', isPrivate: true });
engagement('private-pentest', { category: 'pentest', isPrivate: true, rewardSummary: null });
engagement('shared-public', { invited: true });
// Public: 20 bug bounties with money, the points cases, the closed cases, and 6 VDPs.
for (let i = 0; i < 20; i++) engagement(`public-bb-${String(i).padStart(2, '0')}`);
engagement('points-range', { rewardSummary: POINTS_RANGE });
engagement('points-only', { rewardSummary: POINTS_ONLY });
engagement('ended', { endsAt: when(-DAY) });
engagement('ends-later', { endsAt: when(30 * DAY) });
engagement('banned', { isBanned: true });
engagement('demo', { isDemo: true });
// A bug bounty that pays for success without listing amounts: rewardSummary is null, as on the
// live barracuda engagement.
engagement('pay-for-success', { rewardSummary: null });
for (let i = 0; i < 6; i++) engagement(`public-vdp-${i}`, { category: 'vdp' });

const handles = (f) => bc.engagements.filter(f).map((e) => e.code).sort();
const INVITES = handles((e) => e.invited);
const PRIVATE = handles((e) => e.invited && e.isPrivate);
const EVERY = handles((e) => e.invited || !e.isPrivate);

async function pageThrough(args) {
  const pages = [];
  let cursor;
  for (let i = 0; i < 200; i++) {
    const out = await dispatch('list_programs', { platform: 'bugcrowd', ...args, ...(cursor ? { cursor } : {}) });
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    const page = out.result.bugcrowd;
    pages.push(page);
    cursor = page.next_cursor;
    if (!cursor) return { pages, seen: pages.flatMap((p) => p.programs) };
  }
  throw new Error('paging never ended');
}

test('lists every engagement once: invitations of every kind, then public bug bounties and VDPs', async () => {
  for (const limit of [7, 25, 100]) {
    const { pages, seen } = await pageThrough({ limit });
    const got = seen.map((p) => p.handle);
    assert.equal(new Set(got).size, got.length, `limit ${limit}: no engagement twice, though shared-public is in both lists`);
    assert.deepEqual([...got].sort(), EVERY, `limit ${limit}: every engagement, across the list boundary`);
    assert.deepEqual(got.slice(0, INVITES.length).sort(), INVITES, 'invitations come first');
    assert.ok(pages.every((p) => p.programs.length <= limit), 'no page holds more than limit');
    assert.ok(pages.every((p) => p.total === EVERY.length), 'total counts every engagement once, on every page');
    assert.ok(got.includes('private-vdp') && got.includes('private-pentest'), 'private invitations of every category');
    assert.ok(got.includes('public-vdp-0') && got.includes('public-bb-00'), 'public bug bounties and VDPs without a query');
  }
});

test('private_only lists the private invitations only, and rejects a cursor into the public list', async () => {
  const { seen, pages } = await pageThrough({ private_only: true, limit: 10 });
  assert.deepEqual(seen.map((p) => p.handle).sort(), PRIVATE);
  assert.ok(seen.every((p) => p.visibility === 'private'));
  assert.equal(pages[0].total, PRIVATE.length);
  assert.equal((await dispatch('list_programs', { platform: 'bugcrowd', private_only: true, cursor: '1:0' })).error.code, 'bad_request');
  assert.equal((await dispatch('list_programs', { platform: 'bugcrowd', cursor: 'garbage' })).error.code, 'bad_request');
});

test('a query searches every list on Bugcrowd\'s side', async () => {
  bc.asked.length = 0;
  const { seen, pages } = await pageThrough({ query: 'vdp', limit: 3 });
  assert.deepEqual(seen.map((p) => p.handle).sort(), handles((e) => (e.invited || !e.isPrivate) && e.code.includes('vdp')));
  assert.equal(pages[0].total, 7);
  assert.ok(bc.asked.every((s) => new URLSearchParams(s).get('search') === 'vdp'), 'every request carries the search');
  const shared = (await pageThrough({ query: 'shared' })).pages[0];
  assert.deepEqual(shared.programs.map((p) => p.handle), ['shared-public'], 'a match in both lists is listed once');
  assert.equal(shared.total, 1);
});

test('rows say whether the engagement pays money and whether it takes submissions', async () => {
  const { seen } = await pageThrough({ limit: 100 });
  const by = Object.fromEntries(seen.map((p) => [p.handle, p]));
  for (const p of seen) {
    assert.deepEqual(Object.keys(p), ['platform', 'handle', 'name', 'visibility', 'offers_bounties', 'submissions', 'rewards', 'max_reward', 'currency', 'url'], 'the fields HackerOne rows carry too');
    assert.equal(typeof p.offers_bounties, 'boolean');
  }
  assert.equal(by['public-bb-00'].offers_bounties, true, 'a money range pays');
  assert.equal(by['points-range'].offers_bounties, true, 'points for low findings, money above');
  assert.equal(by['points-only'].offers_bounties, false, 'points only pay no money');
  assert.equal(by['public-vdp-0'].offers_bounties, false, 'a VDP has no reward summary');
  assert.equal(by['private-vdp'].offers_bounties, false);
  assert.equal(by['private-pentest'].offers_bounties, false);
  assert.equal(by['pay-for-success'].offers_bounties, true, 'a bug bounty with no reward summary still pays');
  assert.equal(by['pay-for-success'].rewards, null);
  assert.equal(by['points-range'].rewards, 'Points - $3,000');
  assert.equal(by['public-vdp-0'].rewards, null);
  // max_reward ranks programs without reading each one: the money at the top of the range.
  assert.deepEqual([by['public-bb-00'].max_reward, by['public-bb-00'].currency], [5000, 'USD']);
  assert.equal(by['points-range'].max_reward, 3000, 'points below, money at the top');
  assert.deepEqual([by['points-only'].max_reward, by['points-only'].currency], [null, null], 'points are not money');
  assert.equal(by['pay-for-success'].max_reward, null);

  assert.equal(by['public-bb-00'].submissions, 'open');
  assert.equal(by['ends-later'].submissions, 'open', 'an end date still ahead is open');
  assert.equal(by.ended.submissions, 'ended');
  assert.equal(by.banned.submissions, 'banned');
  assert.equal(by.demo.submissions, 'demo');
  assert.equal(by['private-bb-00'].visibility, 'private');
  assert.equal(by['shared-public'].visibility, 'public');
  assert.equal(by['public-bb-00'].url, 'https://bugcrowd.com/engagements/public-bb-00');
  assert.equal(by['public-bb-00'].platform, 'bugcrowd');
});

test('the list_programs tool text names every visibility a HackerOne row can carry', async () => {
  const { readFile } = await import('node:fs/promises');
  const h1 = await readFile(new URL('../src/platforms/hackerone/agent.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../mcp/src/server.js', import.meta.url), 'utf8');
  const mapping = /visibility: \{([^}]*)\}\[t\.state\] \|\| t\.state/.exec(h1);
  assert.ok(mapping, 'HackerOne maps team state to visibility, passing any other state through');
  const values = [...mapping[1].matchAll(/:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(values.includes('sandbox'));
  const description = /readTool\('list_programs', \{[\s\S]*?description: '((?:[^'\\]|\\.)*)'/.exec(server)[1];
  for (const v of values) assert.ok(description.includes(`"${v}"`), `the description names visibility "${v}"`);
  assert.match(description, /state/i, 'the description says other HackerOne states pass through as they are');
});
