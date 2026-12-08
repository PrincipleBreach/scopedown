// Bugcrowd operations for agents. Bugcrowd has no researcher API, so these read the JSON
// endpoints and page data its own web app uses. Publishing a submission needs a captcha,
// so drafts end in the hunter's own browser tab.

import * as bugcrowd from './program.js';
import { pageRequest } from '../../agent/page.js';
import { bugcrowdFormProps, fillBugcrowdForm } from './page.js';
import { runInPlatform, cached, RunnerError } from '../../agent/runner.js';

export const ORIGIN = 'https://bugcrowd.com';
const BC = ORIGIN;
const PRIORITY_SEVERITY = { 1: 'critical', 2: 'high', 3: 'medium', 4: 'low', 5: 'none' };

async function getJson(path) {
  const out = await runInPlatform(ORIGIN, pageRequest, [{ path, accept: 'application/json' }]);
  if (out?.error) throw new RunnerError(out.error.code, out.error.message);
  if (out.status === 401 || out.status === 403 || /\/user\/sign_in/.test(out.url || '')) throw new RunnerError('signed_out', 'Sign in to Bugcrowd in this browser.');
  if (out.status === 429) throw new RunnerError('rate_limited', 'Bugcrowd is rate limiting this account. Wait a minute and try again.');
  // An error page can still be JSON; it must not read as an empty list.
  if (!(out.status >= 200 && out.status < 300) || typeof out.body !== 'object') throw new RunnerError('platform', `Bugcrowd returned HTTP ${out.status}.`);
  return out.body;
}

// Bugcrowd forwards username@bugcrowdninja.com to the hunter. Its docs say nothing of +tags.
export const ALIAS = {
  plus_tags: 'not_documented',
  note: 'Bugcrowd forwards mail sent to the alias to the user\'s inbox. It does not document +tags on the alias, so use a tagged address only where the program\'s rules show one. A new account\'s alias can take 10 minutes after its first sign-in to work.',
  docs: 'https://docs.bugcrowd.com/researchers/participating-in-program/your-bugcrowdninja-email-address/',
};

// The Hacker Portal's own profile. It also holds the account email and name; only the username
// is kept. No response names the alias: Bugcrowd's docs define it as username@bugcrowdninja.com.
export async function account() {
  return cached('bc:me', 60_000, async () => {
    try {
      const p = await getJson('/profile-service/v1/profile');
      const username = typeof p.username === 'string' && p.username ? p.username : null;
      const plain = username && /^[\w.-]{1,64}$/.test(username);
      return { signed_in: true, username, email_alias: plain ? `${username}@bugcrowdninja.com` : null };
    } catch (e) {
      if (e.code === 'signed_out') return { signed_in: false, username: null, email_alias: null };
      throw e;
    }
  });
}

export async function program(code) {
  return cached(`bc:program:${code}`, 5 * 60_000, async () => {
    const raw = await runInPlatform(ORIGIN, bugcrowd.fetchInPage, bugcrowd.inPageArgs({ code }));
    // Only a missing program is not_found; a refused or failed request is the platform's error.
    if (raw?.error) throw new RunnerError(raw.reason || 'platform', raw.error);
    return bugcrowd.normalize(raw, { fetchedAt: new Date().toISOString() });
  });
}

export async function form(code) {
  return cached(`bc:form:${code}`, 2 * 60_000, async () => {
    const out = await runInPlatform(ORIGIN, bugcrowdFormProps, [code]);
    if (out?.error) throw new RunnerError(out.error.code, out.error.message);
    return out;
  });
}

// What a listed engagement's rewardSummary says, as Bugcrowd serves it: "$100 - $75,000";
// "Points - $3,000" (points for the lowest findings, money above them); "Points" for points only.
// Only an amount of money counts as a bounty. rewardSummary is null on a VDP, and also on a bug
// bounty that lists no amounts (barracuda pays for success and shows no range), so a null summary
// pays when the engagement type is a bug bounty.
export function paysMoney(e) {
  const r = e.rewardSummary;
  if (!r) return e.productEngagementType?.label === 'Bug Bounty' || e.productEngagementType?.iconVariant === 'bug-bounty';
  const parts = [r?.minReward, r?.maxReward, ...String(r?.summary || '').split(/\s+-\s+/)];
  return parts.some((s) => typeof s === 'string' && /\d/.test(s) && !/point/i.test(s));
}

// "open" when the engagement takes submissions, as on HackerOne. Otherwise why not: it ended,
// this account is banned from it, or it is a demo. accessStatus is "open" on every public
// engagement, so it is not read here.
export function submissionState(e, now = Date.now()) {
  if (e.endsAt && Date.parse(e.endsAt) <= now) return 'ended';
  if (e.isBanned) return 'banned';
  if (e.isDemo) return 'demo';
  return 'open';
}

// "$75,000" as a number. "Points" and anything not in dollars is null.
function dollars(text) {
  const m = /^\$([\d,]+)$/.exec(String(text ?? '').trim());
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

const MAX_INVITE_PAGES = 40;

export async function listPrograms({ privateOnly, query, limit = 25, cursor }) {
  const want = String(query || '').trim();
  // Two lists: the accepted invitations (list 0), then the public engagements (list 1). Category ""
  // is every category, so VDPs, pen tests and the rest come with the bug bounties. Bugcrowd searches
  // on its side, so a search covers every engagement, not one page of them. Sorted by name, so the
  // order does not shift while paging.
  const lists = privateOnly ? 1 : 2;
  const at = /^(\d+):(\d+)$/.exec(cursor || '0:0');
  if (!at || Number(at[1]) >= lists) throw new RunnerError('bad_request', 'Unknown cursor. Pass next_cursor from the previous page.');
  const [list, offset] = [Number(at[1]), Number(at[2])];
  const page = (access, n) => getJson(`/engagements.json?${new URLSearchParams({ category: '', page: String(n), access, sort_by: 'name', sort_direction: 'asc', ...(want ? { search: want } : {}) })}`);
  const now = Date.now();
  const handleOf = (e) => String(e.briefUrl || '').split('/').filter(Boolean).pop() || null;
  const row = (e) => ({
    platform: 'bugcrowd',
    handle: handleOf(e),
    name: e.name,
    visibility: e.isPrivate ? 'private' : 'public',
    offers_bounties: paysMoney(e),
    submissions: submissionState(e, now),
    rewards: e.rewardSummary?.summary || null,
    max_reward: dollars(e.rewardSummary?.maxReward),
    currency: dollars(e.rewardSummary?.maxReward) ? 'USD' : null,
    url: `${BC}${e.briefUrl}`,
  });

  // Invitations are few, so they are read whole on every call: the public list then skips any
  // engagement already listed as an invitation, on any page.
  const seen = new Set();
  const mine = [];
  for (let n = 1, read = 0; ; n++) {
    if (n > MAX_INVITE_PAGES) throw new RunnerError('platform', 'Bugcrowd listed more invitations than ScopeDown reads.');
    const body = await page('invite_only', n);
    const rows = body.engagements || [];
    read += rows.length;
    for (const e of rows) {
      const handle = handleOf(e);
      if (!handle || seen.has(handle) || (privateOnly && !e.isPrivate)) continue;
      seen.add(handle);
      mine.push(row(e));
    }
    if (!rows.length || read >= (body.paginationMeta?.totalCount ?? 0)) break;
  }

  // The cursor is "<list>:<offset>". In list 1 the offset counts Bugcrowd's rows, skipped ones too,
  // so a page can hold fewer than limit and the next one still starts in the right place.
  const out = list === 0 ? mine.slice(offset, offset + limit) : [];
  if (privateOnly) {
    return { programs: out, total: mine.length, next_cursor: offset + limit < mine.length ? `0:${offset + limit}` : null };
  }
  // Bugcrowd pages by 24. If it ever sends another page size, the page holding pos is read again.
  let pos = list === 1 ? offset : 0;
  let body = await page('open', 1 + Math.floor(pos / 24));
  const size = body.paginationMeta?.limit || 24;
  if (Math.floor(pos / size) !== Math.floor(pos / 24)) body = await page('open', 1 + Math.floor(pos / size));
  const count = body.paginationMeta?.totalCount ?? (body.engagements || []).length;
  // A public engagement among the invitations is also in the public list, counted once.
  const total = mine.length + count - mine.filter((p) => p.visibility === 'public').length;
  if (list === 0 && out.length === limit) {
    return { programs: out, total, next_cursor: offset + limit < mine.length ? `0:${offset + limit}` : (count ? '1:0' : null) };
  }
  while (out.length < limit && pos < count) {
    const rows = (body.engagements || []).slice(pos % size);
    if (!rows.length) break;
    for (const e of rows) {
      pos++;
      const handle = handleOf(e);
      if (handle && !seen.has(handle)) {
        seen.add(handle);
        out.push(row(e));
      }
      if (out.length === limit) break;
    }
    if (out.length < limit && pos < count) body = await page('open', 1 + Math.floor(pos / size));
  }
  return { programs: out, total, next_cursor: out.length === limit && pos < count ? `1:${pos}` : null };
}

// VRT entries as flat, searchable rows. Bugcrowd names an entry by its full dotted path
// ("cross_site_scripting_xss.stored.non_admin_to_anyone"): leaf ids alone repeat across
// categories. priority is Bugcrowd's baseline P1 to P5; null means it varies by context.
export function flattenVrt(nodes, trail = [], names = []) {
  const rows = [];
  for (const n of nodes || []) {
    const ids = [...trail, n.id];
    const path = [...names, n.name];
    if (n.children?.length) rows.push(...flattenVrt(n.children, ids, path));
    else rows.push({ id: ids.join('.'), name: path.join(' > '), priority: n.priority ?? null });
  }
  return rows;
}

export async function weaknesses(code, { query, limit = 20, cursor }) {
  const f = await form(code);
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const rows = flattenVrt(f.vrt).filter((r) => words.every((w) => `${r.id} ${r.name}`.toLowerCase().includes(w)));
  const from = Number(cursor) || 0;
  return {
    total: rows.length,
    weaknesses: rows.slice(from, from + limit).map(withPriority),
    next_cursor: from + limit < rows.length ? String(from + limit) : null,
    quota: quota(f),
  };
}

export async function resolveWeakness(code, input) {
  const f = await form(code);
  const all = flattenVrt(f.vrt);
  const want = String(input).trim().toLowerCase();
  const exact = all.filter((r) => r.id.toLowerCase() === want || r.name.toLowerCase() === want);
  if (exact.length === 1) return withPriority(exact[0]);
  const words = want.split(/\s+/);
  const found = all.filter((r) => words.every((w) => `${r.id} ${r.name}`.toLowerCase().includes(w)));
  if (found.length === 1) return withPriority(found[0]);
  throw new RunnerError(found.length ? 'ambiguous_weakness' : 'unknown_weakness', found.length
    ? `"${input}" matches several VRT entries. Pick one id: ${found.slice(0, 8).map((r) => `${r.id} (${r.name})`).join('; ')}.`
    : `No VRT entry matches "${input}". Use get_weaknesses to search.`);
}

export function quota(f) {
  const t = f.throttle;
  if (!t) return null;
  return {
    weekly_remaining: t.weeklyRemaining ?? null,
    weekly_cap: t.weeklyCap ?? null,
    at_cap: Boolean(t.atCap || t.atOpenLimit),
    reason: t.reason || null,
  };
}

// Bugcrowd's own app sends every list filter in array form (offset[]=, sort[]=, draft[]=) and
// ignores the bare form, so these do too. Drafts are not submissions yet.
const submissionsPath = (offset) => `/submissions.json?offset[]=${offset}&sort[]=submitted-desc&draft[]=false`;

export async function myReports({ handle, limit = 25, cursor }) {
  // Bugcrowd pages by offset, 25 at a time. The cursor is the offset of the next unread
  // submission, so a page smaller than 25 skips nothing. A filter by program reads up to 4 pages.
  // The same filter always reads the same list, so its cursors stay valid between calls.
  if (cursor && !/^\d+$/.test(cursor)) throw new RunnerError('bad_request', 'Unknown cursor. Pass next_cursor from the previous page.');
  let offset = Number(cursor || 0);
  // A submission names its engagement but not the engagement's code, so a filter by code
  // matches the name the engagement's brief gives. That also tells "Okta" from "Okta labs".
  const code = handle?.toLowerCase();
  const nameKey = (v) => String(v || '').trim().toLowerCase();
  const want = code ? nameKey((await program(code)).name) : null;
  // Bugcrowd's own filter (engagement[]=<code>) narrows the list on its side. The rows are still
  // matched by name here, so if Bugcrowd ignores it the answer is the same, only slower. If it
  // finds nothing, the code may not be what it expects, so the full list is read instead.
  let filter = code ? `&engagement[]=${encodeURIComponent(code)}` : '';
  const rows = [];
  let total = 0;
  for (let read = 0; read < (want ? 4 : 1 + Math.ceil(limit / 25)) && rows.length < limit; read++) {
    let body = await getJson(submissionsPath(offset) + filter);
    if (filter && !body.meta?.totalHits) {
      filter = '';
      body = await getJson(submissionsPath(offset));
    }
    total = body.meta?.totalHits ?? 0;
    const batch = body.submissions || [];
    for (const s of batch) {
      offset++;
      if (want && nameKey(s.engagement_name || s.program_name) !== want) continue;
      rows.push({
        platform: 'bugcrowd',
        id: s.reference_number,
        title: s.caption || s.title,
        state: s.substate,
        program: code || null,
        program_name: s.engagement_name || s.program_name || null,
        created_at: s.submitted_at || s.created_at,
        url: s.submission_url ? `${BC}${s.submission_url}` : null,
      });
      if (rows.length === limit) break;
    }
    if (!batch.length || offset >= total) break;
  }
  return {
    // Filtered here, so Bugcrowd's count of all submissions would mislead.
    total: want ? undefined : total,
    reports: rows,
    next_cursor: offset < total ? String(offset) : null,
    note: want ? 'Filtered by program on this side, reading up to 100 submissions per call. Pass next_cursor until it is null.' : undefined,
  };
}

function withPriority(row) {
  return { ...row, priority_label: row.priority ? `P${row.priority}` : 'varies' };
}

// A submission the hunter filed by hand from a handed-off draft, matched by its exact title.
export async function findFiled(draft, since) {
  const body = await getJson(submissionsPath(0));
  const hit = (body.submissions || []).find((s) => (s.caption || s.title) === draft.title && (!since || (s.submitted_at || s.created_at || '') >= since));
  return hit ? { id: hit.reference_number, url: hit.submission_url ? `${BC}${hit.submission_url}` : null } : null;
}

// What a submission to this engagement needs, read from the engagement's own form.
// Publishing needs a captcha, so Bugcrowd drafts always end in the hunter's browser.
export async function requirements(code) {
  const [f, prog] = await Promise.all([form(code), program(code)]);
  const inScope = prog.scopes.filter((s) => s.inScope);
  const assets = inScope.map((s) => ({
    identifier: s.identifier,
    id: f.targets.find((t) => t.name.trim().toLowerCase() === s.identifier.toLowerCase())?.id || null,
    type: s.type,
    group: s.group,
  }));
  const q = quota(f);
  const blocked = f.disabled ? 'Bugcrowd does not accept submissions from this account to this engagement right now.'
    : q?.at_cap ? 'This account reached its Bugcrowd submission limit for now.'
    : null;
  return {
    can_submit: !blocked,
    blocked_reason: blocked || undefined,
    filing: 'platform_form',
    filing_note: 'Bugcrowd protects publishing with a captcha. After the user approves the draft, ScopeDown fills Bugcrowd\'s form in their browser; they check it, solve the captcha and submit.',
    fields: {
      title: { required: true, max: 150 },
      asset: { required: f.targets.length > 0, note: 'Bugcrowd calls this the target.' },
      weakness: { required: true, source: 'get_weaknesses: a VRT id such as cross_site_scripting_xss.stored.non_admin_to_anyone. Its priority sets the baseline P1 to P5.' },
      severity: { required: true, options: ['none', 'low', 'medium', 'high', 'critical'], note: 'Advisory on Bugcrowd: the VRT entry decides the priority.' },
      url: { required: false, note: 'Bugcrowd "URL / location of vulnerability".' },
      http_request: { required: false, note: 'Bugcrowd "HTTP request".' },
      description: { required: true },
      impact: { required: true },
    },
    custom_fields: [],
    assets,
    quota: q,
  };
}

// The description Bugcrowd receives: the write-up, its impact, and evidence references as
// plain names (the files go in as attachments).
function body(draft) {
  const text = `${draft.description}\n\n## Impact\n\n${draft.impact}`;
  return text.replace(/\{\{attachment:([^}]+)\}\}/g, (_, name) => `\`${name.trim()}\` (attached)`);
}

// Fills Bugcrowd's own form in the hunter's tab (page.js has the in-page half). The hunter
// ticks the terms, solves the captcha and submits; Bugcrowd keeps it as a draft until then.
export const prefill = {
  finish: 'Check it, tick the terms, solve the captcha and submit there.',
  func: fillBugcrowdForm,
  args: (draft, files) => [{
    title: draft.title,
    target: draft.asset ? { id: draft.asset.id ?? null, name: draft.asset.identifier } : null,
    vrt: draft.weakness?.id || null,
    url: draft.url || null,
    description: body(draft),
    request: draft.http_request || null,
    files,
  }],
};

// Fields as Bugcrowd's submission form names them, for the copy-and-finish handoff.
export function formFields(draft) {
  const vrt = draft.weakness ? `${draft.weakness.name} (${draft.weakness.id}${draft.weakness.priority ? `, P${draft.weakness.priority}` : ''})` : null;
  return [
    ['Summary title', draft.title],
    ['Target', draft.asset?.identifier],
    ['Vulnerability type (VRT)', vrt],
    ['URL / location of vulnerability', draft.url],
    ['Description', body(draft)],
    ['HTTP request', draft.http_request],
  ].filter(([, v]) => v != null && v !== '');
}

// Bugcrowd's priority for a VRT entry, as the severity word ScopeDown shows.
export function severityFor(weakness) {
  return weakness?.priority ? PRIORITY_SEVERITY[weakness.priority] : null;
}

export function formUrl(code) {
  return `${BC}/engagements/${encodeURIComponent(code)}/submissions/new`;
}
