// HackerOne operations for agents. Every GraphQL document here is fixed; agents only
// supply validated values for its variables.

import * as hackerone from './program.js';
import { pageRequest } from '../../agent/page.js';
import { pageAttach, fillHackerOneForm } from './page.js';
import { runInPlatform, cached, forget, RunnerError } from '../../agent/runner.js';

export const ORIGIN = 'https://hackerone.com';
const H1 = ORIGIN;
const SEVERITIES = ['none', 'low', 'medium', 'high', 'critical'];

async function gql(query, variables = {}) {
  const out = await runInPlatform(ORIGIN, pageRequest, [{ path: '/graphql', method: 'POST', json: { query, variables }, csrf: true, csrfFrom: '/hacktivity/overview' }]);
  if (out?.error) throw new RunnerError(out.error.code, out.error.message);
  if (out?.status === 429) throw new RunnerError('rate_limited', 'HackerOne is rate limiting this account. Wait a minute and try again.');
  // GraphQL answers errors with 200, so any other status is the platform failing, whatever the body.
  if (!(out?.status >= 200 && out.status < 300) || typeof out.body !== 'object') throw new RunnerError('platform', `HackerOne returned HTTP ${out?.status}.`);
  if (out.body.errors?.length && !out.body.data) throw new RunnerError('platform', `HackerOne: ${out.body.errors[0].message}`);
  return out.body.data;
}

// A list under me. HackerOne answers a signed-out session with me: null, and a cursor it cannot
// read with the list set to null, so those are told apart instead of both reading as signed out.
function meList(data, field, cursor) {
  if (!data?.me) throw new RunnerError('signed_out', 'Sign in to HackerOne in this browser.');
  const conn = data.me[field];
  if (conn) return conn;
  if (cursor) throw new RunnerError('bad_request', 'Unknown cursor. Pass next_cursor from the previous page.');
  throw new RunnerError('platform', 'HackerOne returned no list.');
}

const PRIVATE_STATES = new Set(['soft_launched', 'sandboxed']);

// Every hacker gets username@wearehackerone.com, and HackerOne forwards username+anything@ too.
export const ALIAS = {
  plus_tags: 'supported',
  note: 'HackerOne forwards mail sent to the alias, and to username+anything@wearehackerone.com, to the user\'s inbox. The alias cannot send mail.',
  docs: 'https://docs.hackerone.com/en/articles/8404308-hacker-email-alias',
};

export async function account() {
  return cached('h1:me', 60_000, async () => {
    // HackerOne names the alias itself. If the field ever leaves the schema, GraphQL refuses the
    // whole query, so ask again without it and use the documented form: the sign-in check must not break.
    let data;
    try {
      data = await gql('{ me { username email_alias } }');
    } catch (e) {
      if (!/email_alias/.test(e.message)) throw e;
      data = await gql('{ me { username } }');
    }
    const me = data?.me;
    const username = me?.username || null;
    return { signed_in: Boolean(me), username, email_alias: me?.email_alias || (username ? `${username}@wearehackerone.com` : null) };
  });
}

// The raw team plus the normalized program, cached for five minutes.
export async function program(handle) {
  return cached(`h1:program:${handle}`, 5 * 60_000, async () => {
    const raw = await runInPlatform(ORIGIN, hackerone.fetchInPage, hackerone.inPageArgs({ handle }));
    // Only a missing program is not_found; a refused or failed request is the platform's error.
    if (raw?.error) throw new RunnerError(raw.reason || 'platform', raw.error);
    return hackerone.normalize(raw, { fetchedAt: new Date().toISOString() });
  });
}

// What each program row reads. All of it comes with the list, so ranking programs takes no
// request per program. The reward range is the bounty table's lowest and highest cell; assets
// in scope are counted the way the program page counts them.
export const PROGRAM_ROW = `handle name state offers_bounties submission_state currency launched_at resolved_report_count
  response_efficiency_percentage minimum_bounty_table_value maximum_bounty_table_value
  assets_in_scope: structured_scopes_search(eligible_for_submission: true) { total_count }`;

function programRow(t) {
  const currency = t.currency ? t.currency.toUpperCase() : null;
  const fmt = (n) => (currency === 'USD' ? '$' : `${currency || ''} `) + Number(n).toLocaleString('en-US');
  const [min, max] = [t.minimum_bounty_table_value, t.maximum_bounty_table_value];
  return {
    platform: 'hackerone',
    handle: t.handle,
    name: t.name,
    visibility: { public_mode: 'public', soft_launched: 'private', sandboxed: 'sandbox' }[t.state] || t.state,
    offers_bounties: t.offers_bounties,
    submissions: t.submission_state,
    rewards: max ? (min && min !== max ? `${fmt(min)} - ${fmt(max)}` : fmt(max)) : null,
    max_reward: max || null,
    currency: max ? currency : null,
    in_scope_assets: t.assets_in_scope?.total_count ?? null,
    resolved_reports: t.resolved_report_count ?? null,
    response_efficiency: t.response_efficiency_percentage ?? null,
    launched_at: t.launched_at || null,
    url: `${H1}/${t.handle}`,
  };
}

export async function listPrograms({ privateOnly, query, limit = 25, cursor }) {
  const page = (after, first) => gql(`query ScopeDownPrograms($first: Int!, $after: String, $search: String) {
    me { teams_that_i_can_submit_reports_to(first: $first, after: $after, search: $search) {
      total_count pageInfo { hasNextPage endCursor }
      edges { cursor node { ${PROGRAM_ROW} } }
    } }
  }`, { first, after: after || null, search: query || null });

  if (!privateOnly) {
    const conn = meList(await page(cursor, limit), 'teams_that_i_can_submit_reports_to', cursor);
    return { programs: conn.edges.map((e) => programRow(e.node)), total: conn.total_count, next_cursor: conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null };
  }

  // HackerOne cannot filter by visibility, so read pages of 100 and keep the private ones. The next
  // cursor is the cursor of the last program looked at, so the next call starts right after it.
  const out = [];
  let after = cursor || null;
  let more = true;
  for (let read = 0; read < 5 && more && out.length < limit; read++) {
    const conn = meList(await page(after, 100), 'teams_that_i_can_submit_reports_to', after);
    let i = 0;
    for (; i < conn.edges.length && out.length < limit; i++) {
      after = conn.edges[i].cursor;
      if (PRIVATE_STATES.has(conn.edges[i].node.state)) out.push(programRow(conn.edges[i].node));
    }
    more = i < conn.edges.length || conn.pageInfo.hasNextPage;
  }
  return {
    programs: out,
    next_cursor: more ? after : null,
    note: 'HackerOne has no private filter: each call reads up to 500 programs, so pass next_cursor until it is null.',
  };
}

// Only the weaknesses the program accepts. HackerOne also returns the ones a program hides, which
// its report form does not offer.
export async function weaknesses(handle, { query, limit = 20, cursor }) {
  const search = async (text, first, after) => {
    const data = await gql(`query ScopeDownWeaknesses($handle: String!, $first: Int!, $after: String, $search: String) {
      team(handle: $handle) { team_weaknesses(first: $first, after: $after, search: $search, where: { states: [enabled] }) {
        total_count pageInfo { hasNextPage endCursor } nodes { instruction weakness { id name external_id } }
      } }
    }`, { handle, first, after: after || null, search: text || null });
    const c = data?.team?.team_weaknesses;
    if (!c) throw new RunnerError('not_found', `No HackerOne program "${handle}" is visible to this account.`);
    return c;
  };
  let conn = await search(query, limit, cursor);
  // HackerOne matches one contiguous phrase, so "stored xss" finds nothing. Search the most
  // distinctive word instead and keep the entries that contain every word.
  const words = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!conn.total_count && words.length > 1 && !cursor) {
    const wide = await search([...words].sort((a, b) => b.length - a.length)[0], 100);
    const nodes = wide.nodes.filter((n) => words.every((w) => `${n.weakness.name} ${n.weakness.external_id}`.toLowerCase().includes(w)));
    conn = { total_count: nodes.length, nodes: nodes.slice(0, limit), pageInfo: { hasNextPage: false } };
  }
  return {
    total: conn.total_count,
    weaknesses: conn.nodes.map((n) => ({ id: n.weakness.id, name: n.weakness.name, cwe: n.weakness.external_id || null, program_note: n.instruction || undefined })),
    next_cursor: conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null,
  };
}

// Finds exactly one weakness for a draft, by id, CWE, name, or "name (cwe-id)" as errors list them.
export async function resolveWeakness(handle, input) {
  let want = String(input).trim();
  let id = null;
  if (globalId(want, 'Weakness')) {
    // The search reads names and CWE ids only, so an id is turned into its name first.
    id = want;
    const data = await gql('query ScopeDownWeakness($id: ID!) { node(id: $id) { ... on Weakness { name } } }', { id });
    want = data?.node?.name || want;
  }
  const [, name, code] = want.match(/^(.*\S)\s*\(((?:cwe|capec)-\d+)\)$/i) || [null, want, null];
  const { weaknesses: found } = await weaknesses(handle, { query: name.replace(/^cwe-?/i, ''), limit: 20 });
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  let exact = id ? found.filter((w) => w.id === id)
    : found.filter((w) => (norm(w.name) === norm(name) && (!code || norm(w.cwe) === norm(code))) || norm(w.cwe) === norm(name) || norm(w.cwe) === norm(`cwe ${name}`));
  // A CWE and a CAPEC entry can share a name. Reports are classified by CWE.
  if (exact.length > 1) {
    const cwe = exact.filter((w) => /^cwe-/i.test(w.cwe || ''));
    if (cwe.length === 1) exact = cwe;
  }
  if (exact.length === 1) return exact[0];
  if (found.length === 1) return found[0];
  const candidates = (exact.length ? exact : found).slice(0, 8).map((w) => `${w.name}${w.cwe ? ` (${w.cwe})` : ''}`);
  throw new RunnerError(found.length ? 'ambiguous_weakness' : 'unknown_weakness', found.length
    ? `"${want}" matches several weaknesses. Pick one: ${candidates.join('; ')}.`
    : `This program does not accept a weakness matching "${want}". Use get_weaknesses to find one it does.`);
}

function globalId(id, kind) {
  try {
    return new RegExp(`/${kind}/\\d+$`).test(atob(id));
  } catch {
    return false;
  }
}

export async function disclosed({ handle, query, limit = 10, cursor }) {
  // Only plain words reach the search syntax.
  const words = String(query || '').replace(/[^\p{L}\p{N}\s._-]/gu, ' ').trim();
  const parts = ['disclosed:true'];
  if (handle) parts.push(`team_handle:${handle.replace(/[^\w.-]/g, '')}`);
  if (words) parts.push(`(${words})`);
  if (cursor && !/^\d+$/.test(cursor)) throw new RunnerError('bad_request', 'Unknown cursor. Pass next_cursor from the previous page.');
  const from = Number(cursor || 0);
  const data = await gql(HACKTIVITY, { q: parts.join(' AND '), from, size: limit });
  return hacktivityPage(data, { from, limit });
}

export const HACKTIVITY = `query ScopeDownHacktivity($q: String!, $from: Int!, $size: Int!) {
    search(index: CompleteHacktivityReportIndex, query_string: $q, from: $from, size: $size, sort: { field: "latest_disclosable_activity_at", direction: DESC }) {
      total_count
      nodes { ... on HacktivityDocument { severity_rating cwe disclosed_at total_awarded_amount report { title url substate } team { handle name currency } } }
    }
  }`;

// total_awarded_amount is the bounty paid, in the program's currency. HackerOne leaves it null
// when nothing was paid and when the program hides its amounts, so null is "not shown", not 0.
function hacktivityPage(data, { from, limit }) {
  const total = data.search.total_count;
  return {
    total,
    reports: data.search.nodes.filter((n) => n.report).map((n) => ({
      title: n.report.title,
      url: n.report.url,
      program: n.team?.handle,
      severity: n.severity_rating || null,
      weakness: n.cwe || null,
      state: n.report.substate,
      bounty: n.total_awarded_amount ?? null,
      currency: n.total_awarded_amount != null && n.team?.currency ? n.team.currency.toUpperCase() : null,
      disclosed_at: n.disclosed_at,
    })),
    next_cursor: from + limit < Math.min(total, 10_000) ? String(from + limit) : null,
  };
}

export async function myReports({ handle, limit = 25, cursor }) {
  const data = await gql(`query ScopeDownMyReports($first: Int!, $after: String, $handle: String) {
    me { reports(first: $first, after: $after, handle: $handle, order_by: { direction: DESC, field: created_at }) {
      total_count pageInfo { hasNextPage endCursor }
      nodes { _id title substate created_at url severity { rating } team { handle name } }
    } }
  }`, { first: limit, after: cursor || null, handle: handle || null });
  const conn = meList(data, 'reports', cursor);
  return {
    total: conn.total_count,
    reports: conn.nodes.map((r) => ({
      platform: 'hackerone', id: r._id, title: r.title, state: r.substate, severity: r.severity?.rating || null,
      program: r.team?.handle, created_at: r.created_at, url: r.url,
    })),
    next_cursor: conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null,
  };
}

export async function myReport(id, { cursor } = {}) {
  const data = await gql(`query ScopeDownReport($id: Int!, $after: String) {
    report(id: $id) {
      _id title state substate created_at disclosed_at url vulnerability_information
      severity { rating score } weakness { name external_id } structured_scope { asset_identifier }
      team { handle name } reporter { username }
      activities(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { __typename ... on ActivityInterface { created_at message internal actor { __typename ... on User { username } ... on Team { handle } } } }
      }
    }
  }`, { id: Number(id), after: cursor || null });
  const r = data?.report;
  if (!r) throw new RunnerError('not_found', `Report ${id} is not visible to this account.`);
  // Disclosed reports by other hunters are readable too, so say whose this is.
  const me = (await account()).username;
  // GraphQL shows another hunter's disclosed report without its body or summaries; the report's
  // JSON page has both. A limited disclosure has no body, and its summaries are the write-up.
  const page = r.disclosed_at && !cursor ? await disclosedPage(r._id) : null;
  return {
    platform: 'hackerone', id: r._id, title: r.title, state: r.substate, created_at: r.created_at, url: r.url,
    reporter: r.reporter?.username || null, yours: Boolean(me) && r.reporter?.username === me,
    program: r.team?.handle, severity: r.severity?.rating || null, weakness: r.weakness?.name || null,
    asset: r.structured_scope?.asset_identifier || null,
    description: cursor ? undefined : r.vulnerability_information || page?.vulnerability_information || null,
    disclosed_at: r.disclosed_at || null,
    summaries: page?.summaries,
    thread: (r.activities?.nodes || []).filter((a) => a.message).map((a) => ({
      at: a.created_at, type: a.__typename, by: a.actor?.username || a.actor?.handle || null, message: a.message,
    })),
    thread_cursor: r.activities?.pageInfo?.hasNextPage ? r.activities.pageInfo.endCursor : null,
  };
}

async function disclosedPage(id) {
  const out = await runInPlatform(ORIGIN, pageRequest, [{ path: `/reports/${id}.json`, accept: 'application/json' }]);
  if (out?.error || out?.status !== 200 || typeof out.body !== 'object') return null;
  const summaries = (out.body.summaries || []).filter((s) => s.content).map((s) => ({ by: s.category, content: s.content }));
  return { vulnerability_information: out.body.vulnerability_information || null, summaries: summaries.length ? summaries : undefined };
}

// HackerOne ids arrive as GraphQL global ids ("gid://hackerone/Weakness/60", base64);
// the report form sends the number at the end.
export function dbId(id) {
  if (id == null) return null;
  if (/^\d+$/.test(String(id))) return Number(id);
  try {
    const n = atob(String(id)).split('/').pop();
    return /^\d+$/.test(n) ? Number(n) : null;
  } catch {
    return null;
  }
}

// Rails' nested form encoding, as the report form sends it: report[severity][rating]=high.
function formBody(fields) {
  const out = new URLSearchParams();
  const add = (key, value) => {
    if (value == null) return;
    if (Array.isArray(value)) for (const v of value) add(`${key}[]`, v);
    else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) add(`${key}[${k}]`, v);
    else out.append(key, String(value));
  };
  for (const [k, v] of Object.entries(fields)) add(k, v);
  return out.toString();
}

// Files a draft with the request HackerOne's report form sends: each evidence file goes to
// /attachments, then one POST to /<handle>/reports. (The createReport mutation answers hunters
// with "Insufficient permissions".) `progress` records each finished step, so a worker restart
// resumes without uploading twice, and never files the report twice: an attempt is recorded
// before the POST, and a later run first looks for a report with this title filed since then.
export async function fileReport(draft, { files = [], progress = async () => {} } = {}) {
  const done = { ...(draft.filing || {}) };
  if (done.report_id) return { report_id: done.report_id, url: `${H1}/reports/${done.report_id}` };
  if (done.creating_at) {
    const mine = await myReports({ handle: draft.handle, limit: 10 });
    const hit = mine.reports.find((r) => r.title === draft.title && r.created_at >= new Date(Date.parse(done.creating_at) - 60_000).toISOString());
    if (hit) return { report_id: hit.id, url: `${H1}/reports/${hit.id}` };
  }

  // Uploads are remembered by attachment id, not file name: a file the agent replaced after a
  // failed attempt has a new id, so the retry uploads it instead of reusing the old one.
  done.uploaded ||= {};
  for (const f of files) {
    if (done.uploaded[f.id]) continue;
    const { id, ...file } = f;
    const up = await runInPlatform(ORIGIN, pageAttach, [{ ...file, csrfFrom: '/hacktivity/overview' }]);
    if (up?.error) throw new RunnerError(up.error.code, up.error.message);
    done.uploaded[id] = up.id;
    await progress(done);
  }
  const ids = files.map((f) => done.uploaded[f.id]).filter(Boolean);
  const byName = Object.fromEntries(files.map((f) => [f.name, done.uploaded[f.id]]));

  // {{attachment:name}} in the text becomes HackerOne's inline reference {F<id>}.
  const ref = (text) => String(text).replace(/\{\{attachment:([^}]+)\}\}/g, (all, name) => (byName[name.trim()] ? `{F${byName[name.trim()]}}` : all));
  const description = ref(reportBody(draft));

  done.creating_at = new Date().toISOString();
  await progress(done);
  const rating = draft.severity ? { type: 'manual', rating: draft.severity, calculation_method: 'manual' } : null;
  const out = await runInPlatform(ORIGIN, pageRequest, [{
    path: `/${encodeURIComponent(draft.handle)}/reports`,
    method: 'POST',
    csrf: true,
    csrfFrom: '/hacktivity/overview',
    form: formBody({
      tracer: crypto.randomUUID(),
      report: {
        title: draft.title,
        vulnerability_information: description,
        impact: ref(draft.impact),
        weakness_id: dbId(draft.weakness?.id),
        structured_scope_id: dbId(draft.asset?.id),
        attachment_ids: ids,
        ignore_triggers: false,
        severity: rating,
      },
    }),
  }], { once: true });
  const refused = refusal(out);
  if (refused) throw new RunnerError('platform', refused);
  // The answer is where the form goes next: the new report.
  const next = typeof out.body?.redirect === 'string' ? out.body.redirect : '';
  let reportId = next.match(/(?:\/reports\/|report_ids?(?:\[\]|%5B%5D)?=)(\d+)/i)?.[1] || null;
  if (!reportId) {
    const hit = await findFiled(draft, new Date(Date.parse(done.creating_at) - 60_000).toISOString()).catch(() => null);
    reportId = hit?.id || null;
    if (!reportId && !next) throw new RunnerError('platform', 'HackerOne did not confirm the report. Check your reports on HackerOne before you retry.');
  }
  done.report_id = reportId;
  await progress(done);
  forget('h1:reports');
  return { report_id: reportId, url: reportId ? `${H1}/reports/${reportId}` : null };
}

// Why HackerOne did not file the report, or null when it did.
function refusal(out) {
  if (out?.error) return `HackerOne could not be reached: ${out.error.message}`;
  if (out.status >= 200 && out.status < 300) return null;
  if (out.status === 429) return 'HackerOne is rate limiting this account. Wait a minute and try again.';
  const body = out.body && typeof out.body === 'object' ? out.body : null;
  if (body?.ban_details) return 'HackerOne says this account is banned from this program.';
  // `base` holds the questions a program asks before it takes a report.
  if (body?.base) return `HackerOne asks you to confirm first: ${[].concat(body.base).join(' ')} Use Open HackerOne form to answer and submit.`;
  const messages = [];
  const collect = (value, field) => {
    if (typeof value === 'string') messages.push(field && field !== 'errors' && field !== 'error' ? `${field}: ${value}` : value);
    else if (Array.isArray(value)) for (const v of value) collect(v, field);
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(v, k);
  };
  collect(body);
  return `HackerOne would not file the report (HTTP ${out.status}): ${messages.join('; ').slice(0, 500) || 'no reason given'}.`;
}

// Fills HackerOne's own report form in the hunter's tab (page.js has the in-page half): asset,
// weakness, severity, title, description, impact, the program's custom fields and evidence.
// The hunter reviews and submits; HackerOne keeps the form as their draft until then.
export const prefill = {
  finish: 'Check it and press Submit report there.',
  func: fillHackerOneForm,
  args: (draft, files) => [{
    title: draft.title,
    asset: draft.asset?.identifier || null,
    weakness: draft.weakness?.name || null,
    severity: draft.severity || null,
    description: reportBody(draft),
    impact: draft.impact,
    custom: (draft.custom_fields || []).map((c) => ({ label: c.label, value: c.value })),
    files,
  }],
};

// The report form, for a hunter who wants to finish a draft on HackerOne.
export function formUrl(handle) {
  return `${H1}/${encodeURIComponent(handle)}/reports/new`;
}

// What a report to this program needs, and how it can be filed. Required custom fields
// are filled in HackerOne's own form, so such programs are reviewed in ScopeDown and finished there.
export async function requirements(handle) {
  return cached(`h1:req:${handle}`, 5 * 60_000, async () => {
    const data = await gql(`query ScopeDownRequirements($handle: String!) {
      team(handle: $handle) {
        submission_state i_can_see_report_submit_button i_must_verify_identity_to_submit
        submission_requirements { asset_required weakness_required severity_required_at }
        custom_field_attributes(first: 50) { nodes { __typename
          ... on CustomFieldAttributeInterface { key label required field_type helper_text internal }
          ... on CustomFieldAttributesList { items }
          ... on CustomFieldAttributesText { regex error_message }
          ... on CustomFieldAttributesCheckbox { checkbox_text }
        } }
      }
    }`, { handle });
    const t = data?.team;
    if (!t) throw new RunnerError('not_found', `No HackerOne program "${handle}" is visible to this account.`);
    const prog = await program(handle);
    const custom = (t.custom_field_attributes?.nodes || []).filter((n) => n.key && !n.internal).map((n) => ({
      key: n.key,
      label: n.label.trim(),
      required: Boolean(n.required),
      type: String(n.field_type || 'text').toLowerCase(),
      options: n.items?.length ? n.items : undefined,
      pattern: n.regex || undefined,
      pattern_hint: (n.regex && n.error_message) || undefined,
      help: [n.helper_text, n.checkbox_text].filter(Boolean).join(' ') || undefined,
    }));
    const blocked = t.submission_state !== 'open' ? `Submissions to this program are ${t.submission_state}.`
      : t.i_must_verify_identity_to_submit ? 'HackerOne asks this account to verify its identity before submitting here.'
      : t.i_can_see_report_submit_button === false ? 'This account cannot submit to this program.'
      : null;
    const formOnly = custom.filter((c) => c.required).map((c) => c.label);
    const assets = prog.scopes.filter((s) => s.inScope).map((s) => ({ identifier: s.identifier, id: s.id, type: s.type, bounty: s.bounty, max_severity: s.maxSeverity || undefined }));
    return {
      can_submit: !blocked,
      blocked_reason: blocked || undefined,
      filing: formOnly.length ? 'platform_form' : 'direct',
      filing_note: formOnly.length
        ? `HackerOne only accepts these required fields in its own form: ${formOnly.join('; ')}. After the user approves the draft, ScopeDown fills HackerOne\'s form in their browser, custom fields included; they check it and submit.`
        : 'Filed by ScopeDown after the user approves it.',
      fields: {
        title: { required: true, max: 150 },
        asset: { required: Boolean(t.submission_requirements?.asset_required) || assets.length > 0 },
        weakness: { required: Boolean(t.submission_requirements?.weakness_required), source: 'get_weaknesses: a HackerOne weakness name, CWE id or id' },
        severity: { required: true, options: SEVERITIES },
        cvss_vector: { required: false },
        url: { required: false },
        http_request: { required: false },
        description: { required: true },
        impact: { required: true },
      },
      custom_fields: custom,
      assets,
    };
  });
}

// A report the hunter filed by hand from a handed-off draft: same program, same title.
export async function findFiled(draft, since) {
  const mine = await myReports({ handle: draft.handle, limit: 10 });
  const hit = mine.reports.find((r) => r.title === draft.title && (!since || r.created_at >= since));
  return hit ? { id: hit.id, url: hit.url } : null;
}

// The text HackerOne receives as the vulnerability information.
export function reportBody(draft) {
  const parts = [draft.description];
  if (draft.url) parts.push(`**Affected URL:** ${draft.url}`);
  if (draft.http_request) parts.push(`**Request**\n\n\`\`\`http\n${draft.http_request.replace(/```/g, '`\u200b``')}\n\`\`\``);
  if (draft.cvss_vector) parts.push(`CVSS: \`${draft.cvss_vector}\``);
  return parts.join('\n\n');
}

// Fields as HackerOne's report form names them, for the copy-and-finish handoff.
export function formFields(draft) {
  return [
    ['Title', draft.title],
    ['Asset', draft.asset?.identifier],
    ['Weakness', draft.weakness?.name],
    ['Severity', draft.severity],
    ['Proof of concept', reportBody(draft)],
    ['Impact', draft.impact],
    ...(draft.custom_fields || []).map((c) => [c.label, String(c.value)]),
  ].filter(([, v]) => v != null && v !== '');
}
