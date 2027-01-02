// The functions ScopeDown injects into a platform tab, run against a simulated signed-in
// HackerOne tab. The agent's worker tab shows robots.txt, so it has no csrf-token meta tag.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as hackerone from '../src/platforms/hackerone/program.js';
import { pageRequest } from '../src/agent/page.js';
import * as bugcrowd from '../src/platforms/bugcrowd/program.js';

const TOKEN = 'tok-current';
let shellLoads;

// HackerOne refuses a signed-in POST without the session's CSRF token, like the real site.
function signedInTab({ meta = null } = {}) {
  shellLoads = 0;
  delete globalThis.__scopedownCsrf;
  globalThis.location = { origin: 'https://hackerone.com' };
  globalThis.document = { querySelector: (sel) => (sel === 'meta[name="csrf-token"]' && meta ? { getAttribute: () => meta } : null) };
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      shellLoads++;
      return new Response(`<html><head><meta name="csrf-token" content="${TOKEN}"></head></html>`, { headers: { 'content-type': 'text/html' } });
    }
    if (init.headers?.['X-CSRF-Token'] !== TOKEN) return new Response('{"errors":[{"message":"forbidden"}]}', { status: 403, headers: { 'content-type': 'application/json' } });
    return Response.json({ data: { me: { username: 'hunter' }, team: { handle: 'security', name: 'HackerOne', structured_scopes: { nodes: [], pageInfo: { hasNextPage: false } }, bounty_table: null } } });
  };
}

beforeEach(() => signedInTab());

test('program fetch in a tab without the csrf meta tag reads the token from the site shell', async () => {
  const [handle, queries] = hackerone.inPageArgs({ handle: 'security' });
  const out = await hackerone.fetchInPage(handle, queries);
  assert.equal(out.error, undefined, out.error);
  assert.equal(out.team.handle, 'security');
  assert.equal(shellLoads, 1);

  await hackerone.fetchInPage(handle, queries);
  assert.equal(shellLoads, 1, 'the token is reused within the tab');
});

test('program fetch replaces a stale token once and retries', async () => {
  globalThis.__scopedownCsrf = 'tok-from-an-old-session';
  const [handle, queries] = hackerone.inPageArgs({ handle: 'security' });
  const out = await hackerone.fetchInPage(handle, queries);
  assert.equal(out.error, undefined, out.error);
  assert.equal(shellLoads, 1);
});

test('the meta tag wins when the page has one', async () => {
  signedInTab({ meta: TOKEN });
  const [handle, queries] = hackerone.inPageArgs({ handle: 'security' });
  const out = await hackerone.fetchInPage(handle, queries);
  assert.equal(out.error, undefined, out.error);
  assert.equal(shellLoads, 0);
});

test('pageRequest replaces a stale token once and retries', async () => {
  Object.defineProperty(globalThis, '__scopedownCsrf', { value: 'tok-from-an-old-session', configurable: true });
  const out = await pageRequest({ path: '/graphql', method: 'POST', json: { query: '{ me { username } }' }, csrf: true, csrfFrom: '/hacktivity/overview' });
  assert.equal(out.status, 200, JSON.stringify(out));
  assert.equal(out.body.data.me.username, 'hunter');
});

test('a stale token in the page\'s own meta tag is replaced too, and a form body goes out as one', async () => {
  signedInTab({ meta: 'tok-from-an-old-session' });
  const page = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'POST') sent.push([init.headers['Content-Type'], init.headers['X-Requested-With'], init.body]);
    return page(url, init);
  };
  const out = await pageRequest({ path: '/security/reports', method: 'POST', form: 'report%5Btitle%5D=x', csrf: true });
  assert.equal(out.status, 200);
  assert.equal(shellLoads, 1);
  assert.deepEqual(sent.at(-1), ['application/x-www-form-urlencoded; charset=UTF-8', 'XMLHttpRequest', 'report%5Btitle%5D=x']);
  assert.equal(sent.length, 2);
});

test('a Bugcrowd engagement that does not exist is not_found, not a platform error', async () => {
  globalThis.location = { origin: 'https://bugcrowd.com', pathname: '/robots.txt' };
  globalThis.fetch = async () => new Response('Not Found', { status: 404, headers: { 'content-type': 'text/html' } });
  const out = await bugcrowd.fetchInPage('no-such-engagement');
  assert.equal(out.reason, 'not_found', JSON.stringify(out));
  assert.match(out.error, /no-such-engagement/);
});

test('a Bugcrowd tab on a longer engagement name is not read as the one asked for', async () => {
  const requests = [];
  globalThis.location = { origin: 'https://bugcrowd.com', pathname: '/engagements/tesla-mbo' };
  globalThis.document = { querySelectorAll: () => [{ getAttribute: () => JSON.stringify({ engagementBriefApi: { getBriefVersionDocument: '/engagements/tesla-mbo/brief_versions/v1' } }) }] };
  globalThis.DOMParser = class { parseFromString() { return { querySelectorAll: () => [{ getAttribute: () => JSON.stringify({ engagementBriefApi: { getBriefVersionDocument: '/engagements/tesla/brief_versions/v9' } }) }] }; } };
  globalThis.fetch = async (path) => {
    requests.push(String(path));
    if (String(path).endsWith('.json')) return Response.json({ data: { brief: { name: String(path).includes('tesla-mbo') ? 'Tesla MBO' : 'Tesla' } } });
    return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
  };
  const out = await bugcrowd.fetchInPage('tesla');
  assert.equal(out.error, undefined, out.error);
  assert.equal(out.brief.data.brief.name, 'Tesla', `requests: ${requests.join(', ')}`);
});

test('pageRequest runs a list of requests with one token and answers in order', async () => {
  let inFlight = 0;
  let most = 0;
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') {
      shellLoads++;
      return new Response(`<meta name="csrf-token" content="${TOKEN}">`, { headers: { 'content-type': 'text/html' } });
    }
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    if (init.headers['X-CSRF-Token'] !== TOKEN) return new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
    return Response.json({ n: JSON.parse(init.body).n });
  };
  const reqs = [1, 2, 3, 4, 5].map((n) => ({ path: '/graphql', method: 'POST', json: { n }, csrf: true, csrfFrom: '/hacktivity/overview' }));
  const out = await pageRequest(reqs);
  assert.deepEqual(out.map((r) => r.body.n), [1, 2, 3, 4, 5]);
  assert.equal(shellLoads, 1, 'one token for the whole list');
  assert.ok(most <= 3, `at most three at once, saw ${most}`);
});

test('resolved reports per asset come from every page of HackerOne\'s scope search', async () => {
  // 150 assets: the first query holds 100 of them and the first 100 search documents; the rest
  // page by offset. The search names an asset StructuredScopesIndex/<n> where the asset is StructuredScope/<n>.
  const gid = (kind, n) => Buffer.from(`gid://hackerone/${kind}/${n}`).toString('base64');
  const assets = Array.from({ length: 150 }, (_, i) => ({ id: gid('StructuredScope', 500 + i), asset_identifier: `a${i}.example.com`, eligible_for_submission: true, updated_at: '2026-01-02T00:00:00.000Z' }));
  const docs = [...assets].reverse().map((a, i) => ({ id: gid('StructuredScopesIndex', 649 - i), total_resolved_reports: 649 - i }));
  const froms = [];
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') return new Response(`<meta name="csrf-token" content="${TOKEN}">`, { headers: { 'content-type': 'text/html' } });
    const { query, variables } = JSON.parse(init.body);
    if (/ScopeDownScopeStats/.test(query)) {
      froms.push(variables.from);
      return Response.json({ data: { team: { connection: { total_count: docs.length, nodes: docs.slice(variables.from, variables.from + 100) } } } });
    }
    if (/ScopeDownScopes/.test(query)) return Response.json({ data: { team: { connection: { pageInfo: { hasNextPage: false }, nodes: assets.slice(100) } } } });
    return Response.json({ data: { team: { handle: 'big', name: 'Big', bounty_table: null,
      structured_scopes: { pageInfo: { hasNextPage: true, endCursor: 'c100' }, nodes: assets.slice(0, 100) },
      scope_stats: { total_count: docs.length, nodes: docs.slice(0, 100) } } } });
  };
  const raw = await hackerone.fetchInPage(...hackerone.inPageArgs({ handle: 'big' }));
  assert.equal(raw.error, undefined, raw.error);
  assert.deepEqual(froms, [100], 'one more page for the last 50 documents');
  const p = hackerone.normalize(raw, { fetchedAt: '2026-11-23T00:00:00.000Z' });
  assert.equal(p.scopes.length, 150);
  assert.ok(p.scopes.every((s, i) => s.resolvedReports === 500 + i), 'each asset gets its own count, from either page');
  assert.equal(p.scopes[0].updatedAt, '2026-01-02T00:00:00.000Z');
});

// The popup asks for the hunter's alias along with the program; HackerOne names it itself.
function h1Account({ aliasGone = false } = {}) {
  const queries = [];
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') return new Response(`<meta name="csrf-token" content="${TOKEN}">`, { headers: { 'content-type': 'text/html' } });
    const { query } = JSON.parse(init.body);
    queries.push(query);
    if (/me \{ username email_alias/.test(query)) {
      return aliasGone
        ? Response.json({ errors: [{ message: "Field 'email_alias' doesn't exist on type 'User'" }] })
        : Response.json({ data: { me: { username: 'hunter', email_alias: 'hunter@wearehackerone.com' } } });
    }
    if (/me \{ username/.test(query)) return Response.json({ data: { me: { username: 'hunter' } } });
    return Response.json({ data: { team: { handle: 'security', name: 'HackerOne', structured_scopes: { nodes: [], pageInfo: { hasNextPage: false } }, bounty_table: null } } });
  };
  return queries;
}

test('the popup\'s program read also names the hunter\'s HackerOne alias', async () => {
  h1Account();
  const out = await hackerone.fetchInPage(...hackerone.inPageArgs({ handle: 'security', account: true }));
  assert.equal(out.error, undefined, out.error);
  assert.deepEqual(out.account, { username: 'hunter', email_alias: 'hunter@wearehackerone.com' });
  assert.deepEqual(out.warnings, [], 'the account query adds no warnings to the program');
});

test('if HackerOne drops email_alias, the alias is the documented form', async () => {
  const queries = h1Account({ aliasGone: true });
  const out = await hackerone.fetchInPage(...hackerone.inPageArgs({ handle: 'security', account: true }));
  assert.equal(out.error, undefined, out.error);
  assert.equal(out.account.email_alias, 'hunter@wearehackerone.com');
  assert.ok(queries.includes('{ me { username } }'), 'asked again without the field');
});

test('a program read for agents asks nothing about the account', async () => {
  const queries = h1Account();
  const out = await hackerone.fetchInPage(...hackerone.inPageArgs({ handle: 'security' }));
  assert.equal(out.account, undefined);
  assert.ok(!queries.some((q) => /\bme \{/.test(q)), queries.join('\n'));
});

function bugcrowdEngagement(profile) {
  globalThis.location = { origin: 'https://bugcrowd.com', pathname: '/engagements/tesla' };
  globalThis.document = { querySelectorAll: () => [{ getAttribute: () => JSON.stringify({ engagementBriefApi: { getBriefVersionDocument: '/engagements/tesla/brief_versions/v1' } }) }] };
  globalThis.fetch = async (path) => {
    if (String(path) === '/profile-service/v1/profile') return profile ? Response.json(profile) : new Response('', { status: 401 });
    if (String(path).endsWith('.json')) return Response.json({ data: { brief: { name: 'Tesla' } } });
    return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
  };
}

test('the Bugcrowd alias is the profile username at the alias domain, and nothing else is kept', async () => {
  bugcrowdEngagement({ username: 'hunter', email: 'private@example.com', firstName: 'Private' });
  const out = await bugcrowd.fetchInPage(...bugcrowd.inPageArgs({ code: 'tesla', account: true }));
  assert.equal(out.error, undefined, out.error);
  assert.deepEqual(out.account, { username: 'hunter', email_alias: 'hunter@bugcrowdninja.com' });
});

test('a Bugcrowd username that is not a plain name, or no profile, leaves the alias out', async () => {
  bugcrowdEngagement({ username: 'a b@evil' });
  assert.equal((await bugcrowd.fetchInPage(...bugcrowd.inPageArgs({ code: 'tesla', account: true }))).account, null);
  bugcrowdEngagement(null);
  const out = await bugcrowd.fetchInPage(...bugcrowd.inPageArgs({ code: 'tesla', account: true }));
  assert.equal(out.error, undefined, 'the program still reads');
  assert.equal(out.account, null);
});
