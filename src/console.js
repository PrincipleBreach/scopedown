// ScopeDown agent console: review drafts, see what agents did, set what they may do.
// Hash routes: #/drafts, #/drafts/<id>, #/scope, #/activity, #/settings.

import { h, $, ago, bytes, when } from './ui/dom.js';
import { icon, arrow } from './ui/icons.js';
import { renderMarkdown } from './ui/markdown.js';
import { dialog, toast } from './ui/overlay.js';
import { severity } from './ui/severity.js';
import { openLightbox } from './ui/lightbox.js';
import { redactImage } from './ui/redact.js';
import { ADAPTERS, getAdapter, AGENT_PERMISSIONS } from './platforms/index.js';
import { LIMITS, limit, scopeNotify } from './agent/limits.js';
import { similar } from './agent/similar.js';
import { CATEGORIES } from './agent/assets.js';
import { WHATS_NEW, CHANGELOG_URL } from './whats-new.js';

const ext = globalThis.browser ?? globalThis.chrome;
const label = (id) => getAdapter(id)?.label || id;
// Strong when the draft waits for you, red only when filing failed.
const STATUS = {
  pending_review: { label: 'Waiting', tone: 'strong' },
  submitting: { label: 'Filing', tone: '' },
  submitted: { label: 'Filed', tone: 'done' },
  rejected: { label: 'Rejected', tone: '' },
  handed_off: { label: 'On platform', tone: '' },
  failed: { label: 'Failed', tone: 'bad' },
};
const FILTERS = {
  all: { label: 'All', test: () => true },
  waiting: { label: 'Waiting', test: (d) => d.status === 'pending_review' || d.status === 'submitting' },
  filed: { label: 'Filed', test: (d) => d.status === 'submitted' || d.status === 'handed_off' },
  attention: { label: 'Needs attention', test: (d) => d.status === 'failed' || d.status === 'rejected' },
};
const CONNECTION = {
  connected: ['Connected', 'live'],
  connecting: ['Connecting', ''],
  disconnected: ['Reconnecting', ''],
  host_missing: ['Bridge not installed', 'bad'],
  needs_permission: ['Needs permission', 'bad'],
  off: ['Agents off', ''],
};
const EDITABLE = ['pending_review', 'rejected', 'failed'];
const RANK = { critical: 0, high: 1, medium: 2, low: 3, none: 4 };
// Waiting drafts are reviewed worst first, and the oldest first within a severity.
const reviewOrder = (a, b) => (RANK[a.severity] ?? 5) - (RANK[b.severity] ?? 5) || a.created_at.localeCompare(b.created_at);

// How the drafts list can be ordered. Waiting drafts default to worst first.
const SORTS = {
  recent: ['Recently changed', (a, b) => b.updated_at.localeCompare(a.updated_at)],
  oldest: ['Oldest first', (a, b) => a.created_at.localeCompare(b.created_at)],
  severity: ['Worst first', reviewOrder],
  program: ['By program', (a, b) => `${a.platform}:${a.handle}`.localeCompare(`${b.platform}:${b.handle}`) || b.updated_at.localeCompare(a.updated_at)],
};
const TITLES = { drafts: 'Drafts', scope: 'Scope', activity: 'Activity', settings: 'Settings' };

let drafts = [];
let agent = null;
let editing = null; // draft id with the edit form open
let dirty = false; // the edit form holds changes that are not saved
let showSource = false; // the draft's description and impact as Markdown source
const selected = new Set(); // drafts ticked in the list
let lastList = []; // draft ids in the order the list last showed them, for j and k on a draft
const expanded = new Set(); // programs on the Scope page showing every change
let news = null; // { from, to } after an update, until the user dismisses the note

async function call(type, payload = {}) {
  const r = await ext.runtime.sendMessage({ type, ...payload });
  if (!r?.ok) throw new Error(r?.error || 'The extension did not answer.');
  return r.result;
}

// ---------------------------------------------------------------- small pieces

function status(s) {
  const st = STATUS[s] || { label: s, tone: '' };
  return h('span', { class: 'badge', dataset: { tone: st.tone } }, st.label);
}

function pageHead({ title, lede, side }) {
  return h('header', { class: 'page-head' },
    h('div', { class: 'page-title' }, h('h1', { text: title }), lede ? h('p', { class: 'lede', text: lede }) : null),
    side || null);
}

// An empty place: what will be there, and how to get it.
function empty(iconName, title, text, action) {
  return h('div', { class: 'empty' }, icon(iconName, { size: 28 }), h('h2', { text: title }), text ? h('p', { text }) : null, action || null);
}

// A segmented control of links, each with its count.
function segments(label, items) {
  return h('nav', { class: 'seg', 'aria-label': label }, items.map(({ text, href, current, n }) => h('a', { href, 'aria-current': String(current) }, text, n == null ? null : h('span', { class: 'n', text: String(n) }))));
}

function command(text) {
  const b = h('button', { class: 'cmd', type: 'button', title: 'Copy' }, h('code', { text }), h('span', { class: 'cmd-copy', text: 'Copy' }));
  b.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text);
    flash(b.querySelector('.cmd-copy'), 'Copied');
  });
  return b;
}

function flash(el, text) {
  const before = el.textContent;
  el.textContent = text;
  el.closest('.item')?.classList.add('done');
  clearTimeout(el._flash);
  el._flash = setTimeout(() => {
    el.textContent = before;
    el.closest('.item')?.classList.remove('done');
  }, 1400);
}

// Kinds: primary (filled), secondary (gray), plain (a word). A block button fills its column.
const btnClass = (kind, { small = false, block = false } = {}) => ['btn', kind === 'primary' && 'btn--primary', kind === 'plain' && 'btn--plain', small && 'btn--sm', block && 'btn--block btn--split'].filter(Boolean).join(' ');

function button(text, fn, { kind = 'primary', go, small = false, block = false, type = 'button' } = {}) {
  const b = h('button', { class: btnClass(kind, { small, block }), type }, h('span', { text }), go ? arrow(go) : null);
  if (fn) b.addEventListener('click', () => busy(b, fn));
  return b;
}

function linkOut(text, href, { kind = 'primary' } = {}) {
  return h('a', { class: btnClass(kind, { block: true }), href, target: '_blank', rel: 'noopener' }, h('span', { text }), arrow('out'));
}

async function busy(el, fn) {
  el.disabled = true;
  el.setAttribute('aria-busy', 'true');
  try {
    return await fn();
  } catch (e) {
    toast(e.message, { tone: 'error' });
    return null;
  } finally {
    el.disabled = false;
    el.removeAttribute('aria-busy');
  }
}

// ---------------------------------------------------------------- data and routing

async function load() {
  [drafts, agent] = await Promise.all([call('drafts:list'), call('agent:get')]);
  for (const id of selected) if (!drafts.some((d) => d.id === id)) selected.delete(id);
  const waiting = drafts.filter((d) => d.status === 'pending_review').length;
  $('#count').hidden = !waiting;
  $('#count').textContent = String(waiting);
  $('#count').setAttribute('aria-label', `${waiting} waiting`);
  // Filing that failed is the one thing in the sidebar shown in red.
  const failed = drafts.filter((d) => d.status === 'failed').length;
  $('#failed').hidden = !failed;
  $('#failed').textContent = String(failed);
  $('#failed').setAttribute('aria-label', `${failed} failed`);
  $('#failed').title = `${failed} failed to file`;
  const state = agent.settings.agentEnabled ? agent.connection.state : 'off';
  const [text, tone] = CONNECTION[state] || [state, ''];
  const conn = $('#conn');
  conn.dataset.state = state;
  conn.dataset.tone = tone;
  conn.textContent = text;
  conn.title = agent.connection.error || 'Agent connection';
}

function route() {
  const [path, query = ''] = location.hash.replace(/^#/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, params: new URLSearchParams(query) };
}

// Changes the query of the current page without a hashchange, then draws it again.
function setQuery(change) {
  const { parts, params } = route();
  for (const [k, v] of Object.entries(change)) {
    if (v == null || v === '') params.delete(k);
    else params.set(k, v);
  }
  const q = params.toString();
  history.replaceState(null, '', `#/${parts.join('/')}${q ? `?${q}` : ''}`);
  currentHash = location.hash;
  return render();
}

// navigated: the user went to another page, so focus moves to its title and it is announced.
async function render({ navigated = false } = {}) {
  await load();
  const { parts, params } = route();
  const tab = TITLES[parts[0]] ? parts[0] : 'drafts';
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  let content;
  if (tab === 'drafts' && parts[1]) content = await draftView(parts[1]);
  else if (tab === 'scope') content = await scopeView(params);
  else if (tab === 'activity') content = await activityView(params);
  else if (tab === 'settings') content = await settingsView();
  else content = draftsView(params);
  if (news && WHATS_NEW.length) content.prepend(newsNote());

  // A live refresh keeps the control the user was in (a search field, a checkbox) focused.
  const was = document.activeElement?.dataset?.keep
    ? { key: document.activeElement.dataset.keep, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd }
    : null;
  $('#view').replaceChildren(content);
  const title = content.querySelector('h1')?.textContent || TITLES[tab];
  document.title = `${title} · ScopeDown`;
  if (was) {
    const el = $('#view').querySelector(`[data-keep="${CSS.escape(was.key)}"]`);
    el?.focus();
    if (el && was.start != null) el.setSelectionRange?.(was.start, was.end);
  } else if (navigated) {
    const h1 = $('#view').querySelector('h1');
    if (h1) {
      h1.tabIndex = -1;
      h1.focus({ preventScroll: true });
    }
    $('#announce').textContent = title;
    window.scrollTo(0, 0);
  }
  if (tab === 'settings' && params.get('focus')) document.getElementById(params.get('focus'))?.scrollIntoView({ block: 'start' });
}

// The note an update leaves: what changed, once.
function newsNote() {
  const close = h('button', { class: 'btn btn--plain btn--sm', type: 'button', 'aria-label': 'Dismiss what\u2019s new' }, 'Dismiss');
  close.addEventListener('click', async () => {
    news = null;
    await ext.storage.local.remove('whatsNew');
    render();
  });
  return h('section', { class: 'panel news', 'aria-label': 'What\u2019s new' },
    h('div', { class: 'news-head' }, h('h2', { text: `What\u2019s new in ScopeDown ${news.to}` }), close),
    h('ul', {}, WHATS_NEW.map((line) => h('li', { text: line }))),
    h('a', { class: 'link link--muted', href: CHANGELOG_URL, target: '_blank', rel: 'noopener' }, 'Everything that changed', arrow('out')));
}

// ---------------------------------------------------------------- drafts

// Every word of the search must appear in the title, program, asset, agent or id.
function matches(d, q) {
  const hay = [d.title, d.handle, d.program?.name, label(d.platform), d.asset?.identifier, d.source, d.id].filter(Boolean).join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

function draftsView(params) {
  const PAGE = limit(agent.settings, 'pageSize');
  const filter = FILTERS[params.get('filter')] ? params.get('filter') : 'all';
  const sort = SORTS[params.get('sort')] ? params.get('sort') : filter === 'waiting' ? 'severity' : 'recent';
  const q = params.get('q') || '';
  const list = drafts.filter(FILTERS[filter].test).filter((d) => !q || matches(d, q)).sort(SORTS[sort][1]);
  lastList = list.map((d) => d.id);
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const page = Math.min(pages, Math.max(1, Number(params.get('page')) || 1));
  const shown = list.slice((page - 1) * PAGE, page * PAGE);
  const ready = agent.settings.agentEnabled && agent.connection.state === 'connected';

  const head = pageHead({ title: 'Drafts', lede: 'Reports your agents drafted. You decide what gets filed.' });
  if (!drafts.length) {
    return h('div', { class: 'page' }, head, ready
      ? h('div', { class: 'panel' }, empty('inbox', 'No drafts yet', 'When an agent calls draft_report, the report shows up here for you to review.'))
      : setupSection());
  }

  const link = (change) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) if (v == null) next.delete(k); else next.set(k, v);
    if (!('page' in change)) next.delete('page');
    return `#/drafts?${next}`;
  };
  const filters = segments('Filter drafts', Object.entries(FILTERS).map(([key, f]) => ({
    text: f.label, href: link({ filter: key === 'all' ? null : key, sort: null }), current: key === filter, n: drafts.filter(f.test).length,
  })));
  const search = h('input', { class: 'input', type: 'search', value: q, placeholder: 'Search drafts', spellcheck: 'false', 'aria-label': 'Search drafts', 'data-keep': 'drafts-search' });
  let typing;
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => setQuery({ q: search.value.trim() || null, page: null }), 160);
  });
  const sortMenu = h('select', { class: 'input sort', 'aria-label': 'Sort drafts', 'data-keep': 'drafts-sort' }, Object.entries(SORTS).map(([k, [t]]) => h('option', { value: k, selected: k === sort, text: t })));
  sortMenu.addEventListener('change', () => setQuery({ sort: sortMenu.value, page: null }));
  const toolbar = h('div', { class: 'toolbar' }, filters,
    h('div', { class: 'toolbar-end' }, h('label', { class: 'search' }, icon('search', { size: 14 }), search), sortMenu));

  if (!list.length) {
    return h('div', { class: 'page' }, head, toolbar, h('div', { class: 'panel' }, q
      ? empty('search', `No drafts match \u201c${q}\u201d`, 'Search looks at titles, programs, assets, agents and ids.', h('button', { class: 'btn', type: 'button', onClick: () => setQuery({ q: null }) }, 'Clear search'))
      : empty('inbox', `Nothing in ${FILTERS[filter].label.toLowerCase()}`, null, h('a', { class: 'btn', href: '#/drafts' }, 'Show all drafts'))));
  }

  const rows = h('ul', { class: 'panel list drafts' }, listHead(shown), shown.map((d) => h('li', { class: 'draft-li', dataset: { selected: String(selected.has(d.id)) } },
    h('input', { type: 'checkbox', class: 'check', checked: selected.has(d.id), 'aria-label': `Select \u201c${d.title}\u201d`, 'data-keep': `check:${d.id}`, onChange: (e) => { if (e.target.checked) selected.add(d.id); else selected.delete(d.id); render(); } }),
    h('a', { class: 'item draft', href: `#/drafts/${d.id}`, 'data-id': d.id, 'data-keep': `row:${d.id}` },
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title draft-title', text: d.title }),
        h('span', { class: 'item-sub' }, `${label(d.platform)} · `, h('span', { class: 'mono', text: d.handle }), [d.asset?.identifier, d.source].filter(Boolean).map((x) => ` · ${x}`).join(''))),
      h('span', { class: 'draft-sev' }, severity(d.severity)),
      h('span', { class: 'draft-status' }, status(d.status)),
      h('time', { class: 'draft-when', datetime: d.updated_at, title: when(d.updated_at), text: ago(d.updated_at) }),
      icon('chevron', { size: 14 }),
    ))));
  const pager = pages > 1 ? h('div', { class: 'pager' },
    h('span', { text: `${(page - 1) * PAGE + 1}–${Math.min(page * PAGE, list.length)} of ${list.length}` }),
    h('nav', { 'aria-label': 'Pages' },
      h('a', { class: 'btn btn--sm', href: link({ page: String(page - 1) }), hidden: page <= 1 }, arrow('back'), h('span', { text: 'Previous' })),
      h('a', { class: 'btn btn--sm', href: link({ page: String(page + 1) }), hidden: page >= pages }, h('span', { text: 'Next' }), arrow('next')))) : null;
  return h('div', { class: 'page' }, head, toolbar, rows, pager);
}

// The row over the list: select the page, and act on what is ticked.
function listHead(shown) {
  const picked = drafts.filter((d) => selected.has(d.id));
  const all = shown.length > 0 && shown.every((d) => selected.has(d.id));
  const box = h('input', { type: 'checkbox', class: 'check', checked: all, 'aria-label': 'Select every draft on this page', 'data-keep': 'check:all' });
  box.indeterminate = !all && shown.some((d) => selected.has(d.id));
  box.addEventListener('change', () => {
    for (const d of shown) if (box.checked) selected.add(d.id); else selected.delete(d.id);
    render();
  });
  if (!picked.length) {
    return h('li', { class: 'list-head' }, box, h('span', { class: 'muted', text: 'Select drafts to reject or delete several at once. Keys: j and k move, x selects, ? lists the rest.' }));
  }
  const rejectable = picked.filter((d) => ['pending_review', 'failed'].includes(d.status));
  const deletable = picked.filter((d) => d.status !== 'submitting');
  const reject = rejectable.length ? button(`Reject ${rejectable.length}`, () => rejectMany(rejectable), { kind: 'secondary', small: true }) : null;
  const del = deletable.length ? h('button', { class: 'btn btn--sm btn--danger', type: 'button' }, `Delete ${deletable.length}`) : null;
  del?.addEventListener('click', () => busy(del, () => deleteMany(deletable)));
  const clear = h('button', { class: 'btn btn--plain btn--sm', type: 'button' }, 'Clear');
  clear.addEventListener('click', () => { selected.clear(); render(); });
  return h('li', { class: 'list-head list-head--bulk' }, box, h('strong', { text: `${picked.length} selected` }), h('span', { class: 'bulk-actions' }, reject, del, clear));
}

async function rejectMany(list) {
  const r = await dialog({ title: `Reject ${list.length} draft${list.length === 1 ? '' : 's'}?`, body: 'Each agent reads your note through get_draft and can revise its draft.', confirm: 'Reject', fields: [{ name: 'note', label: 'Note for the agents', multiline: true, placeholder: 'What has to change before these can be filed?' }] });
  if (r.action !== 'confirm') return;
  for (const d of list) await call('draft:reject', { id: d.id, note: r.note });
  for (const d of list) selected.delete(d.id);
  toast(`Rejected ${list.length} draft${list.length === 1 ? '' : 's'}. The agents can revise them.`);
  await render();
}

async function deleteMany(list) {
  const r = await dialog({ title: `Delete ${list.length} draft${list.length === 1 ? '' : 's'}?`, body: 'They are removed from ScopeDown with their files. Nothing on the platforms changes.', confirm: `Delete ${list.length}`, tone: 'danger' });
  if (r.action !== 'confirm') return;
  for (const d of list) await call('draft:delete', { id: d.id });
  for (const d of list) selected.delete(d.id);
  toast(`Deleted ${list.length} draft${list.length === 1 ? '' : 's'}.`);
  await render();
}

async function draftView(id) {
  const d = drafts.find((x) => x.id === id);
  const back = h('a', { class: 'link link--muted back', href: '#/drafts' }, arrow('back'), h('span', { text: 'Drafts' }));
  if (!d) {
    return h('div', { class: 'page' }, back, h('div', { class: 'panel' }, empty('file', 'Draft not found', 'It may have been deleted.')));
  }
  const editable = EDITABLE.includes(d.status);
  // Opened from a link rather than the list: step through every draft, newest first.
  if (!lastList.includes(d.id)) lastList = [...drafts].sort(SORTS.recent[1]).map((x) => x.id);
  const at = lastList.indexOf(d.id);
  const step = (to, dir) => (to ? h('a', { class: 'btn btn--plain btn--sm', href: `#/drafts/${to}`, title: dir === 'next' ? 'Next draft (j)' : 'Previous draft (k)' }, dir === 'next' ? 'Next' : 'Previous') : null);
  const nav = at >= 0 && lastList.length > 1
    ? h('span', { class: 'draft-nav' }, h('span', { class: 'muted', text: `${at + 1} of ${lastList.length}` }), step(lastList[at - 1], 'prev'), step(lastList[at + 1], 'next'))
    : null;
  const page = h('div', { class: 'page page--wide draft-page' }, h('div', { class: 'draft-bar' }, back, nav),
    h('div', { class: 'detail' }, sheet(d, editable), rail(d, editable)));
  if (editable) dropTarget(page, d);
  return page;
}

// A program called like its platform ("HackerOne" on HackerOne) reads better by handle.
function programLabel(d) {
  const name = d.program?.name || d.handle;
  return name === label(d.platform) ? d.handle : name;
}

function attachmentChip(d) {
  return (name) => {
    const a = (d.attachments || []).find((x) => x.name === name);
    if (!a) return h('code', { text: `{{attachment:${name}}}` });
    const chip = h('a', { class: 'chip', href: '#', title: `Open ${name}` }, icon('clip', { size: 12 }), name);
    chip.addEventListener('click', (e) => { e.preventDefault(); openFile(a); });
    return chip;
  };
}

// A field the program requires and the draft lacks is red; one it may leave out is only "Not set".
// Drafts from before 1.6 do not record what was required, so they read as optional.
function unsetField(d, key) {
  return d.required?.[key] ? h('span', { class: 'blank', text: 'Missing' }) : h('span', { class: 'muted', text: 'Not set' });
}

// The draft as the report it will be. Edit mode keeps the page and puts fields in place.
function sheet(d, editable) {
  const view = h('div', { class: 'seg seg--sm', role: 'group', 'aria-label': 'Show the text as' },
    ...[['Preview', false], ['Markdown', true]].map(([t, source]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(showSource === source), title: source ? 'The text exactly as it is sent' : 'The text as the platform shows it' }, t);
      b.addEventListener('click', () => { showSource = source; render(); });
      return b;
    }));
  const head = h('header', { class: 'doc-head' },
    h('span', { class: 'doc-where' }, `${label(d.platform)} · ${programLabel(d)} · `, h('span', { class: 'mono', text: d.id })),
    h('span', { class: 'doc-head-end' }, editing === d.id ? null : view, status(d.status)));
  if (editing === d.id && editable) return h('article', { class: 'panel doc', 'aria-label': 'Edit draft' }, head, editForm(d));

  const row = (k, v) => (v ? [h('dt', { text: k }), h('dd', {}, v)] : []);
  const md = (text) => (showSource ? h('pre', { class: 'source', text }) : renderMarkdown(text, { attachment: attachmentChip(d) }));
  // Edits left unsaved in this browser (a closed tab, a crash) wait to be picked up again.
  const kept = editable ? savedEdit(d) : null;
  let resume = null;
  if (kept) {
    const go = h('button', { class: 'btn btn--sm', type: 'button' }, 'Resume editing');
    go.addEventListener('click', () => { editing = d.id; render(); });
    const drop = h('button', { class: 'btn btn--plain btn--sm', type: 'button' }, 'Discard');
    drop.addEventListener('click', () => { forgetEdit(d.id); toast('Unsaved edits discarded.'); render(); });
    resume = h('div', { class: 'resume' }, h('span', { text: `You have edits from ${ago(kept.at)} that are not saved.` }), h('span', { class: 'buttons' }, drop, go));
  }
  return h('article', { class: 'panel doc' }, head, resume,
    h('h1', { class: 'doc-title', text: d.title }),
    h('dl', { class: 'ledger' },
      row('Program', d.program?.url ? h('a', { class: 'inline-link', href: d.program.url, target: '_blank', rel: 'noopener', text: d.program.name || d.handle }) : d.handle),
      row('Asset', d.asset?.identifier ? h('span', { class: 'mono', text: d.asset.identifier }) : unsetField(d, 'asset')),
      row(getAdapter(d.platform)?.weaknessLabel || 'Weakness', d.weakness ? h('span', {}, d.weakness.name, d.weakness.priority ? h('span', { class: 'muted mono', text: `  P${d.weakness.priority}` }) : null) : unsetField(d, 'weakness')),
      row('Severity', severity(d.severity)),
      row('CVSS', d.cvss_vector ? h('span', { class: 'mono', text: d.cvss_vector }) : null),
      row('URL', d.url ? h('span', {}, h('span', { class: 'mono', text: d.url }), d.url_note ? h('span', { class: 'url-note', text: d.url_note }) : null) : null),
      row('Request', d.http_request ? h('pre', { text: d.http_request }) : null),
      (d.custom_fields || []).map((cf) => row(cf.label, cf.value === true ? 'Yes' : cf.value === false ? 'No' : String(cf.value))),
      row('Agent', h('span', {}, d.source, h('span', { class: 'muted', text: ` · ${when(d.created_at)}` }))),
      row('Report', d.report?.url ? h('a', { class: 'inline-link mono', href: d.report.url, target: '_blank', rel: 'noopener', text: d.report.id ? `#${d.report.id}` : 'Open' }) : null)),
    h('section', { class: 'doc-block' }, h('h2', { class: 'label', text: 'Description' }), md(d.description)),
    h('section', { class: 'doc-block' }, h('h2', { class: 'label', text: 'Impact' }), md(d.impact)));
}

// Unsaved edits are kept in this browser as they are typed, so a closed tab or a crash loses
// nothing. A copy made against an older version of the draft is not offered back.
const EDIT_KEY = (id) => `scopedown:edit:${id}`;
function savedEdit(d) {
  try {
    const copy = JSON.parse(localStorage.getItem(EDIT_KEY(d.id)) || 'null');
    return copy?.base === d.updated_at ? copy : null;
  } catch {
    return null;
  }
}
function forgetEdit(id) {
  localStorage.removeItem(EDIT_KEY(id));
  dirty = false;
}

// Asks before unsaved edits are thrown away. Resolves true when it is fine to leave.
async function leaveEdit() {
  if (!dirty) return true;
  const r = await dialog({ title: 'Discard your changes?', body: 'Your edits to this draft are not saved.', confirm: 'Discard', cancel: 'Keep editing', tone: 'danger' });
  if (r.action !== 'confirm') return false;
  if (editing) forgetEdit(editing);
  editing = null;
  return true;
}

function editForm(d) {
  const kept = savedEdit(d);
  const v = kept || d;
  const title = h('textarea', { class: 'input edit-title', rows: '2', maxlength: '150', 'aria-label': 'Title' });
  title.value = v.title;
  const sev = h('select', { class: 'input', 'aria-label': 'Severity', style: 'width:auto' }, ['none', 'low', 'medium', 'high', 'critical'].map((s) => h('option', { value: s, selected: s === v.severity, text: s[0].toUpperCase() + s.slice(1) })));
  const desc = h('textarea', { class: 'input', rows: '20', 'aria-label': 'Description' });
  desc.value = v.description;
  const impact = h('textarea', { class: 'input', rows: '6', 'aria-label': 'Impact' });
  impact.value = v.impact;
  const values = () => ({ title: title.value.replace(/\s*\n\s*/g, ' '), severity: sev.value, description: desc.value, impact: impact.value });
  const same = (x) => x.title === d.title && x.severity === d.severity && x.description === d.description && x.impact === d.impact;
  const note = h('span', { class: 'edit-state', 'aria-live': 'polite' });
  const track = () => {
    const now = values();
    dirty = !same(now);
    if (dirty) localStorage.setItem(EDIT_KEY(d.id), JSON.stringify({ base: d.updated_at, at: new Date().toISOString(), ...now }));
    else localStorage.removeItem(EDIT_KEY(d.id));
    note.textContent = dirty ? 'Unsaved changes, kept in this browser' : '';
  };
  const save = h('button', { class: 'btn btn--primary', type: 'submit' }, h('span', { text: 'Save changes' }));
  const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
  cancel.addEventListener('click', async () => {
    if (!(await leaveEdit())) return;
    editing = null;
    render();
  });
  const field = (name, el) => h('label', { class: 'field' }, h('span', { class: 'label', text: name }), el);
  const form = h('form', { class: 'edit-form' },
    field('Title', title), field('Severity', sev), field('Description', desc), field('Impact', impact),
    h('div', { class: 'edit-foot' }, h('span', {}, 'Markdown. Embed a file with ', h('code', { text: '{{attachment:name}}' }), '. ', note), h('span', { class: 'buttons' }, cancel, save)));
  form.addEventListener('input', track);
  form.addEventListener('change', track);
  // Cmd/Ctrl+Enter saves, Escape cancels, as in most editors.
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { e.preventDefault(); cancel.click(); }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(save, async () => {
      await call('draft:save', { id: d.id, fields: values() });
      forgetEdit(d.id);
      editing = null;
      toast('Changes saved.');
      await render();
    });
  });
  if (kept) {
    dirty = !same(kept);
    note.textContent = dirty ? 'Unsaved changes, kept in this browser' : '';
    if (dirty) setTimeout(() => toast(`Restored the edits you had not saved, from ${ago(kept.at)}.`), 0);
  }
  setTimeout(() => title.focus(), 0);
  return form;
}

// What happens next, and the controls for it.
function rail(d, editable) {
  const adapter = getAdapter(d.platform);
  const platform = label(d.platform);
  const direct = d.mode?.filing === 'direct' && Boolean(adapter?.agent.file);
  const files = (d.attachments || []).length;

  const say = {
    pending_review: direct
      ? ['Waiting for you. ', `Submit report files it on ${platform} under your account${files ? `, with ${files} file${files > 1 ? 's' : ''}` : ''}.`]
      // mode.note is written for the agent, so the user gets the platform's own finishing line.
      : [`Finished in ${platform}'s form. `, adapter?.agent.prefill ? `ScopeDown fills it in a new tab. ${adapter.agent.prefill.finish}` : 'ScopeDown opens the form and lists each field to paste.'],
    submitting: [`Filing on ${platform}. `, 'This takes a few seconds.'],
    submitted: [`Filed ${ago(d.updated_at)}`, d.report?.id ? ` as report #${d.report.id}.` : '.'],
    rejected: ['You rejected it. ', d.review_note ? `Your note: ${d.review_note}` : 'The agent can revise it with update_draft.'],
    handed_off: handedOff(d, platform),
    failed: ['Filing failed. ', d.error || ''],
  }[d.status] || [''];
  const stateLine = h('p', { class: 'state-line', dataset: { tone: d.status === 'failed' ? 'bad' : '' } }, h('strong', { text: say[0] }), say.slice(1).join(''));
  const open = ['pending_review', 'failed'].includes(d.status);
  const others = similar(d, drafts);
  const { checks, blockers } = readiness(d, { direct, others });

  const primary = [];
  if (d.status === 'submitted' && d.report?.url) primary.push(linkOut('View report', d.report.url));
  const openForm = (kind) => button(`Open ${platform} form`, async () => {
    // Where ScopeDown fills the form itself, the clipboard is left alone.
    if (!adapter?.agent.prefill) await copyAll(d, { quiet: true });
    await call('draft:handoff', { id: d.id });
    toast(adapter?.agent.prefill
      ? `Opening ${platform}'s form. ScopeDown fills it in. ${adapter.agent.prefill.finish}`
      : `Opened ${platform}'s form. Every field is on your clipboard, and listed here one by one.`);
  }, { kind, go: 'out', block: true });
  if (d.status === 'handed_off') primary.push(openForm('secondary'));
  if (open) {
    if (direct) {
      const b = button(d.status === 'failed' ? 'Retry submit' : 'Submit report', () => submit(d), { go: 'next', block: true });
      if (blockers.length) {
        b.disabled = true;
        b.setAttribute('aria-describedby', 'submit-blocked');
      }
      primary.push(b);
    }
    primary.push(openForm(direct ? 'secondary' : 'primary'));
  }
  const blocked = blockers.length ? h('p', { class: 'blocked', id: 'submit-blocked', text: `Submit waits for: ${blockers.join(', ')}. Edit the draft or ask the agent to update it.` }) : null;

  const text = [];
  if (editable && editing !== d.id) text.push(button('Edit', () => { editing = d.id; render(); }, { kind: 'plain', small: true }));
  if (['pending_review', 'failed'].includes(d.status)) text.push(button('Reject', () => reject(d), { kind: 'plain', small: true }));
  if (d.status !== 'submitting') text.push(button('Delete', () => remove(d), { kind: 'plain', small: true }));

  const showFields = d.status === 'handed_off' || (!direct && ['pending_review', 'failed'].includes(d.status));
  return h('aside', { class: 'inspector', 'aria-label': 'Review' },
    h('section', { class: 'panel pane pane--lead' }, stateLine,
      open ? h('ul', { class: 'checks', 'aria-label': 'Before you file' }, checks) : null,
      primary.length ? h('div', { class: 'pane-actions' }, primary) : null,
      blocked,
      text.length ? h('div', { class: 'pane-text-actions' }, text) : null),
    others.length ? similarBlock(others) : null,
    showFields ? fieldsBlock(d) : null,
    filesBlock(d, editable),
    historyBlock(d));
}

// What the draft has and lacks before it is filed. Blockers are what the program requires and
// the draft does not carry; the rest are things worth a look.
function readiness(d, { direct, others }) {
  const weakness = getAdapter(d.platform)?.weaknessLabel || 'Weakness';
  const files = (d.attachments || []).length;
  const out = [];
  const blockers = [];
  const add = (tone, text) => out.push(h('li', { dataset: { tone } }, icon(tone === 'ok' ? 'check' : tone === 'note' ? 'dot' : 'alert', { size: 14 }), h('span', { text })));
  for (const [key, name] of [['asset', 'Asset'], ['weakness', weakness]]) {
    const has = key === 'asset' ? d.asset?.identifier : d.weakness;
    if (has) add('ok', `${name} set`);
    else if (d.required?.[key]) { add('bad', `${name} missing, the program requires one`); blockers.push(name.toLowerCase()); }
    else add('note', `No ${name.toLowerCase()}; the program does not require one`);
  }
  if (d.url_note) add('warn', d.url_note);
  add(files ? 'ok' : 'note', files ? `${files} file${files === 1 ? '' : 's'} attached` : 'No evidence attached');
  if ((d.custom_fields || []).length) add('ok', `${d.custom_fields.length} custom field${d.custom_fields.length === 1 ? '' : 's'}, filled in ${direct ? 'the report' : 'the form'}`);
  if (others.length) add('warn', `${others.length} similar draft${others.length === 1 ? '' : 's'} for this program, below`);
  return { checks: out, blockers };
}

// Drafts for the same program that may report the same bug, so nothing is filed twice.
function similarBlock(others) {
  return pane(`Similar drafts · ${others.length}`, null, h('ul', { class: 'panel list similar' }, others.map((o) => h('li', {},
    h('a', { class: 'item', href: `#/drafts/${o.id}` },
      h('span', { class: 'item-main' }, h('span', { class: 'item-title similar-title', text: o.title }), h('span', { class: 'item-sub', text: [o.asset?.identifier, ago(o.updated_at)].filter(Boolean).join(' · ') })),
      status(o.status))))));
}

// A part of the inspector: a small heading with its own action, over a panel.
function pane(title, action, body) {
  return h('section', { class: 'pane-group' }, h('div', { class: 'pane-head' }, h('h2', { class: 'label', text: title }), action || null), body);
}

// What the hand-off left for the hunter: filled fields, anything to do by hand, the last steps.
function handedOff(d, platform) {
  const p = d.prefill;
  const prefill = getAdapter(d.platform)?.agent.prefill;
  const last = `${prefill?.finish || ''} ${platform} keeps it as a draft until you do; ScopeDown marks it filed once it shows up in your reports.`;
  if (!prefill) return ['Opened in the form. ', `Paste each field below into ${platform}'s form. It is marked filed once it shows up in your ${platform} reports.`];
  if (!p) return [`Filling ${platform}'s form in the new tab. `, last];
  if (p.error) return ['ScopeDown could not fill the form. ', `${p.error} Paste each field below instead.`];
  const missed = p.missed.length ? ` By hand: ${p.missed.join('; ')}.` : '';
  return [`Filled: ${p.filled.join(', ')}.`, `${missed} ${last}`];
}

// The platform form's fields in its own order, one click each.
function fieldsBlock(d) {
  const fields = getAdapter(d.platform)?.agent.formFields(d) || [];
  const all = h('button', { class: 'link link--muted', type: 'button' }, 'Copy all');
  all.addEventListener('click', () => copyAll(d));
  return pane(`${label(d.platform)} form`, all,
    h('ul', { class: 'panel list fields' }, fields.map(([k, v]) => {
      const end = h('span', { class: 'item-end item-end--hover', text: 'Copy' });
      const b = h('button', { class: 'item', type: 'button', title: `Copy ${k}` }, h('span', { class: 'item-main' }, h('span', { class: 'item-sub', text: k }), h('span', { class: 'field-value', text: String(v).split('\n').find((l) => l.trim() && !/^\s*#{1,6}\s/.test(l)) || '' })), end);
      b.addEventListener('click', async () => {
        await navigator.clipboard.writeText(String(v));
        flash(end, 'Copied');
      });
      return h('li', {}, b);
    })));
}

async function copyAll(d, { quiet = false } = {}) {
  const fields = getAdapter(d.platform)?.agent.formFields(d) || [];
  await navigator.clipboard.writeText(fields.map(([k, v]) => `${k}:\n${v}`).join('\n\n'));
  if (!quiet) toast(`Copied ${fields.length} fields in ${label(d.platform)}'s order.`);
}

const MAX_FILES = 10;
// Screenshots go through the cover tool first, where "Attach original" is one click away.
const COVERABLE = /^image\/(png|jpeg|webp)$/;

// Attaches files the user picked or dropped, one by one, and says how it went.
async function attachFiles(d, list) {
  const room = MAX_FILES - (d.attachments || []).length;
  const files = [...list].slice(0, Math.max(0, room));
  if (list.length > files.length) toast(`A draft holds ${MAX_FILES} files. ${list.length - files.length} not attached.`, { tone: 'error' });
  const added = [];
  for (const picked of files) {
    try {
      const file = COVERABLE.test(picked.type) ? await redactImage(picked) : picked;
      if (!file) continue;
      const buf = new Uint8Array(await file.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      await call('file:add', { id: d.id, name: file.name, base64: btoa(s) });
      added.push(file.name);
    } catch (e) {
      toast(`${picked.name}: ${e.message}`, { tone: 'error' });
    }
  }
  if (added.length) toast(added.length === 1 ? `Attached ${added[0]}.` : `Attached ${added.length} files.`);
  render();
}

// Files dropped anywhere on an editable draft are attached to it.
function dropTarget(page, d) {
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let depth = 0;
  page.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; page.classList.add('dropping'); });
  page.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; page.classList.remove('dropping'); } });
  page.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  page.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    page.classList.remove('dropping');
    if (e.dataTransfer.files.length) attachFiles(d, e.dataTransfer.files);
  });
}

function filesBlock(d, editable) {
  const files = d.attachments || [];
  const picker = h('input', { type: 'file', multiple: true, hidden: true });
  picker.addEventListener('change', () => attachFiles(d, picker.files));
  const add = editable && files.length < MAX_FILES ? h('button', { class: 'link link--muted', type: 'button' }, 'Add file') : null;
  add?.addEventListener('click', () => picker.click());

  const list = files.length ? h('ul', { class: 'panel list files' }, files.map((a) => {
    const image = /^image\/(png|jpeg|gif|webp)$/.test(a.type);
    const thumb = h(image ? 'button' : 'span', { class: 'thumb', type: image ? 'button' : null, 'aria-label': image ? `View ${a.name}` : null, disabled: image ? true : null }, icon(image ? 'image' : 'file'));
    if (image) {
      call('file:get', { fileId: a.id }).then((f) => {
        const src = `data:${f.type};base64,${f.base64}`;
        thumb.replaceChildren(h('img', { src, alt: '' }));
        thumb.disabled = false;
        thumb.addEventListener('click', () => openLightbox({ src, name: a.name }));
      }).catch(() => {});
    }
    const open = h('button', { class: 'btn btn--plain btn--sm', type: 'button', 'aria-label': `Open ${a.name}` }, 'Open');
    open.addEventListener('click', () => openFile(a));
    const rm = editable ? h('button', { class: 'btn btn--plain btn--sm', type: 'button', 'aria-label': `Remove ${a.name}` }, 'Remove') : null;
    rm?.addEventListener('click', async () => {
      const r = await dialog({ title: `Remove ${a.name}?`, body: 'It will not be attached when the report is filed.', confirm: 'Remove', tone: 'danger' });
      if (r.action !== 'confirm') return;
      await call('file:remove', { id: d.id, fileId: a.id });
      toast(`Removed ${a.name}.`);
      render();
    });
    return h('li', { class: 'item file' }, thumb,
      h('div', { class: 'item-main' }, h('span', { class: 'file-name mono', text: a.name, title: a.name }), h('span', { class: 'item-sub', text: `${bytes(a.size)} · ${a.added_by === 'user' ? 'you' : a.added_by}` })),
      h('span', { class: 'file-actions' }, open, rm));
  })) : null;

  const hint = editable
    ? 'Drop files anywhere on this draft, or add them. Screenshots open in a tool to cover secrets first. Up to 10 files of 20 MB.'
    : 'No files.';
  return h('div', { class: 'evidence' }, pane(files.length ? `Evidence · ${files.length}` : 'Evidence', h('span', {}, add, picker),
    list || h('div', { class: 'panel pane-hint' }, hint)),
    list && editable ? h('p', { class: 'drop-hint', text: 'Drop files anywhere on this draft to attach them.' }) : null);
}

function historyBlock(d) {
  const names = { created: 'Drafted', edited: 'Edited', submitting: 'Filing started', submitted: 'Filed', rejected: 'Rejected', handed_off: 'Opened in the form', prefilled: 'Filled the form', 'prefill failed': 'Could not fill the form', failed: 'Filing failed' };
  return pane('History', null,
    h('ol', { class: 'timeline' }, [...d.history].reverse().slice(0, 12).map((e) => h('li', {},
      h('span', {}, names[e.event] || e.event[0].toUpperCase() + e.event.slice(1), h('span', { class: 'muted', text: ` · ${e.by === 'user' ? 'you' : e.by}` })),
      h('time', { datetime: e.at, title: when(e.at), text: ago(e.at) })))));
}

async function openFile(a) {
  const f = await call('file:get', { fileId: a.id });
  const bin = atob(f.base64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  // Agent-supplied HTML or SVG is downloaded, never rendered in the extension's origin.
  const safe = /^(image\/(png|jpeg|gif|webp)|video\/|text\/plain|application\/(pdf|json))/.test(f.type);
  const url = URL.createObjectURL(new Blob([buf], { type: safe ? f.type : 'application/octet-stream' }));
  const link = h('a', { href: url, target: safe ? '_blank' : null, download: safe ? null : f.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function submit(d) {
  const files = (d.attachments || []).length;
  const r = await dialog({
    title: `Submit to ${programLabel(d)}?`,
    body: h('div', { style: 'display:grid;gap:16px' }, h('p', { text: `${label(d.platform)} receives the report as shown, under your account.` }),
      h('dl', { class: 'ledger', style: '--ledger-key:72px' },
        h('dt', { text: 'Asset' }), h('dd', { class: 'mono', text: d.asset?.identifier || 'None' }),
        h('dt', { text: 'Severity' }), h('dd', {}, severity(d.severity)),
        h('dt', { text: 'Files' }), h('dd', { text: files ? `${files} attached` : 'None' }))),
    confirm: 'Submit report',
  });
  if (r.action !== 'confirm') return;
  const out = await call('draft:submit', { id: d.id, reviewed: d.updated_at });
  if (out.status === 'submitted') toast('Report filed.', { action: out.report?.url ? { label: 'View', run: () => window.open(out.report.url, '_blank', 'noopener') } : null });
  else toast(out.error || 'Filing failed.', { tone: 'error' });
  await render();
}

async function reject(d) {
  const r = await dialog({ title: 'Reject this draft?', body: 'The agent reads your note through get_draft and can revise the draft.', confirm: 'Reject', fields: [{ name: 'note', label: 'Note for the agent', multiline: true, placeholder: 'What has to change before this can be filed?' }] });
  if (r.action !== 'confirm') return;
  await call('draft:reject', { id: d.id, note: r.note });
  toast('Draft rejected. The agent can revise it.');
  await render();
}

async function remove(d) {
  const r = await dialog({ title: 'Delete this draft?', body: 'It is removed from ScopeDown with its files. Nothing on the platform changes.', confirm: 'Delete draft', tone: 'danger' });
  if (r.action !== 'confirm') return;
  await call('draft:delete', { id: d.id });
  toast('Draft deleted.');
  location.hash = '#/drafts';
}

// ---------------------------------------------------------------- scope

const SCOPE_KINDS = {
  new: { label: 'New', kinds: ['added', 'program_added'] },
  changed: { label: 'Changed', kinds: ['changed'] },
  removed: { label: 'Removed', kinds: ['removed', 'program_removed'] },
  all: { label: 'All', kinds: null },
};
const PERIODS = { '24h': ['Last 24 hours', 1], '7d': ['Last 7 days', 7], '30d': ['Last 30 days', 30], '90d': ['Last 90 days', 90] };
const ASSET_TYPES = { web: 'Web', wildcard: 'Wildcard', api: 'API', network: 'IPs and ranges', android: 'Android', ios: 'iOS', executable: 'Executable', source_code: 'Source code', hardware: 'Hardware', iot: 'IoT', cloud: 'Cloud', blockchain: 'Blockchain', ai_model: 'AI model', other: 'Other' };
const CHANGE_WORD = {
  added: ['New', 'strong'], changed: ['Changed', ''], removed: ['Removed', ''],
  program_added: ['New program', 'strong'], program_removed: ['Gone', ''],
};
const FIELD_NAMES = { in_scope: 'In scope', bounty: 'Bounty', max_severity: 'Max severity', group: 'Group', reward: 'Reward', type: 'Type', location: 'Location', asset: 'Name' };
const ROWS_PER_PROGRAM = 8;
const COPYABLE = new Set(['web', 'wildcard', 'api', 'network']);
let scopePoll = null;

// The page's filters live in the hash, so a view can be bookmarked and the back button works.
function scopeLink(params, change = {}) {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(change)) {
    if (v == null || v === '') next.delete(k);
    else next.set(k, v);
  }
  if (!('page' in change)) next.delete('page');
  const q = next.toString();
  return `#/scope${q ? `?${q}` : ''}`;
}

function scopeStatusLine(st) {
  const running = st.state === 'running';
  const platforms = Object.entries(st.platforms);
  const parts = platforms.map(([id, p]) => {
    if (running && p.stage && p.stage !== 'done' && p.stage !== 'failed') {
      const [n, of] = p.stage === 'reading' ? [p.read, p.to_read] : [p.checked, p.programs];
      return `${label(id)} ${p.stage} ${n} of ${of}`;
    }
    return p.programs ? `${p.programs} ${label(id)}` : null;
  }).filter(Boolean);
  // Only a check that read everything counts as checked.
  const last = platforms.map(([, p]) => p.last_complete_at).filter(Boolean).sort().at(-1);
  const errors = running ? [] : platforms.filter(([, p]) => p.errors?.length).map(([id, p]) => `${label(id)}: ${p.errors[0]}${p.errors.length > 1 ? ` (and ${p.errors.length - 1} more)` : ''}`);
  let word = ['Not checked yet', ''];
  if (running) word = ['Checking', 'live'];
  else if (last) word = [`Checked ${ago(last)}`, ''];
  else if (st.finished_at) word = ['Check failed', 'bad'];
  return h('div', { class: 'scope-state', id: 'scope-state', 'aria-live': 'polite' },
    h('span', { class: 'status', dataset: { tone: word[1] }, text: word[0] }),
    parts.length ? h('span', { class: 'scope-state-text', text: running ? parts.join(' · ') : `${parts.join(', ')} programs` }) : null,
    errors.length ? h('span', { class: 'scope-state-text bad', text: errors.join(' ') }) : null);
}

async function checkNow(btn) {
  await busy(btn, async () => {
    await call('scope:check');
    await new Promise((r) => setTimeout(r, 400));
  });
  render();
}

function watchScope() {
  clearTimeout(scopePoll);
  scopePoll = setTimeout(async () => {
    if (route().parts[0] !== 'scope') return;
    const st = await call('scope:status').catch(() => null);
    if (!st) return;
    if (st.state === 'running') {
      document.getElementById('scope-state')?.replaceWith(scopeStatusLine(st));
      watchScope();
    } else render();
  }, 2000);
}

function changeText(e) {
  if (e.kind === 'program_added') return e.assets ? `${e.assets} assets` : 'New to you';
  if (e.kind === 'program_removed') return 'You can no longer submit here';
  if (e.kind !== 'changed') return [e.asset_type, e.group, e.reward].filter(Boolean).join(' · ');
  const yes = (v) => (v === true ? 'yes' : v === false ? 'no' : v ?? 'none');
  return Object.entries(e.changes || {}).map(([k, v]) => (Array.isArray(v) ? `${FIELD_NAMES[k] || k} ${yes(v[0])} to ${yes(v[1])}` : `${k === 'notes' ? 'Notes' : k} ${v}`)).join(' · ');
}

function scopeRow(e) {
  const [word, tone] = CHANGE_WORD[e.kind] || [e.kind, ''];
  const programEvent = e.kind.startsWith('program_');
  const end = h('span', { class: 'item-end item-end--hover', text: 'Copy' });
  const facts = [];
  if (!programEvent) {
    facts.push(e.in_scope ? null : 'Out of scope');
    facts.push(e.bounty === true ? 'Bounty' : e.bounty === false ? 'No bounty' : null);
  }
  const body = [
    h('span', { class: 'change-kind' }, h('span', { class: 'badge', dataset: { tone }, text: word })),
    h('span', { class: 'item-main' },
      h('span', { class: programEvent ? 'item-title change-name' : 'item-title change-asset mono', text: programEvent ? e.program_name : e.asset }),
      h('span', { class: 'item-sub', text: [changeText(e), e.location].filter(Boolean).join(' · ') })),
    h('span', { class: 'change-facts' },
      e.max_severity ? severity(e.max_severity) : null,
      facts.some(Boolean) ? h('span', { class: 'muted', text: facts.filter(Boolean).join(' · ') }) : null),
    h('time', { class: 'change-when', datetime: e.at, title: `${when(e.at)}${e.dated_by === 'platform' ? `, dated by ${label(e.platform)}` : ', when ScopeDown noticed'}`, text: ago(e.at) }),
    programEvent ? h('span', { class: 'item-end' }, arrow('out')) : end,
  ];
  if (programEvent) {
    return h('li', {}, h('a', { class: 'item change', href: e.program_url, target: '_blank', rel: 'noopener', title: `Open ${e.program_name}` }, body));
  }
  const b = h('button', { class: 'item change', type: 'button', title: `Copy ${e.asset}` }, body);
  b.addEventListener('click', async () => {
    await navigator.clipboard.writeText(e.asset);
    flash(end, 'Copied');
  });
  return h('li', {}, b);
}

// New in-scope targets a tester can paste into a tool: hosts, URLs, APIs and IP ranges.
const newTargets = (events) => [...new Set(events.filter((e) => e.kind === 'added' && e.in_scope && COPYABLE.has(e.category)).map((e) => e.asset))];

async function setMuted(key, on) {
  const muted = scopeNotify(agent.settings).muted.filter((m) => m !== key);
  if (on) muted.push(key);
  await setPreference({ scopeNotify: { muted } }, on ? 'Muted. No notifications for this program; its changes stay listed here.' : 'Unmuted. New scope here notifies you again.');
}

function programBlock(g, params, { all }) {
  const key = `${g.platform}:${g.program}`;
  const muted = scopeNotify(agent.settings).muted.includes(key);
  const counts = Object.entries(g.counts).map(([k, n]) => `${n} ${(CHANGE_WORD[k]?.[0] || k).toLowerCase()}`).join(' · ');
  const targets = [...new Set(g.events.filter((e) => e.kind === 'added' && e.in_scope && COPYABLE.has(e.category)).map((e) => e.asset))];
  const copy = targets.length ? h('button', { class: 'btn btn--sm', type: 'button' }, `Copy ${targets.length} target${targets.length === 1 ? '' : 's'}`) : null;
  copy?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(targets.join('\n'));
    toast(`Copied ${targets.length} new in-scope target${targets.length === 1 ? '' : 's'} from ${g.program_name}, one per line.`);
  });
  const open = all || expanded.has(key);
  const shown = open ? g.events : g.events.slice(0, ROWS_PER_PROGRAM);
  const mute = h('button', { class: 'btn btn--plain btn--sm', type: 'button', title: muted ? 'New scope here notifies you again' : 'No notifications for this program. Its changes stay listed here.', 'data-keep': `mute:${key}` }, muted ? 'Unmute' : 'Mute');
  mute.addEventListener('click', () => busy(mute, () => setMuted(key, !muted)));
  const more = h('button', { class: 'program-more', type: 'button', 'aria-expanded': 'false', 'data-keep': `more:${key}` }, `Show all ${g.events.length} changes`, icon('chevron', { size: 12 }));
  more.addEventListener('click', async () => {
    expanded.add(key);
    await render();
    // Focus lands on the first row that was hidden, where reading goes on.
    const rows = [...document.querySelectorAll('.program')].find((s) => s.dataset.key === key)?.querySelectorAll('.item.change');
    rows?.[ROWS_PER_PROGRAM]?.focus();
  });
  return h('section', { class: 'panel program', 'aria-label': g.program_name, dataset: { muted: String(muted), key } },
    h('header', { class: 'program-head' },
      h('div', { class: 'program-title' },
        h('h2', {}, h('a', { class: 'program-link', href: g.program_url, target: '_blank', rel: 'noopener' }, g.program_name, arrow('out')), muted ? h('span', { class: 'badge', text: 'Muted' }) : null),
        h('p', {}, [label(g.platform), g.visibility].filter(Boolean).join(' · '), ' · ', h('span', { class: 'mono', text: g.program }), counts ? ` · ${counts}` : '')),
      h('div', { class: 'program-actions' },
        mute,
        all ? null : h('a', { class: 'btn btn--plain btn--sm', href: scopeLink(params, { program: key }) }, 'Only this program'),
        copy)),
    h('ul', { class: 'list changes' }, shown.map(scopeRow)),
    g.events.length > shown.length ? more : null);
}

// The changes on screen as a file: CSV for a spreadsheet, Markdown for notes or an agent.
// Cells that a spreadsheet would read as a formula get a leading quote.
function exportChanges(events, format) {
  const row = (e) => ({
    when: e.at,
    platform: label(e.platform),
    program: e.program_name,
    handle: e.program,
    change: CHANGE_WORD[e.kind]?.[0] || e.kind,
    asset: e.kind.startsWith('program_') ? '' : e.asset,
    in_scope: e.kind.startsWith('program_') ? '' : e.in_scope ? 'yes' : 'no',
    bounty: e.bounty === true ? 'yes' : e.bounty === false ? 'no' : '',
    max_severity: e.max_severity || '',
    details: [changeText(e), e.location].filter(Boolean).join(' · '),
  });
  const rows = events.map(row);
  const day = new Date().toISOString().slice(0, 10);
  let text;
  let type;
  if (format === 'csv') {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const cols = Object.keys(row(events[0] || { kind: '' }));
    text = `${[cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n')}\r\n`;
    type = 'text/csv';
  } else {
    const esc = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
    const byProgram = new Map();
    for (const r of rows) {
      const k = `${r.program} (${r.platform} · ${r.handle})`;
      if (!byProgram.has(k)) byProgram.set(k, []);
      byProgram.get(k).push(r);
    }
    text = `# Scope changes, exported ${day}\n\n${[...byProgram].map(([k, list]) => `## ${esc(k)}\n\n| When | Change | Asset | In scope | Bounty | Max severity | Details |\n|---|---|---|---|---|---|---|\n${list.map((r) => `| ${r.when.slice(0, 10)} | ${esc(r.change)} | ${r.asset ? `\`${esc(r.asset).replace(/`/g, '')}\`` : ''} | ${r.in_scope} | ${r.bounty} | ${r.max_severity} | ${esc(r.details)} |`).join('\n')}\n`).join('\n')}`;
    type = 'text/markdown';
  }
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = h('a', { href: url, download: `scopedown-scope-${day}.${format === 'csv' ? 'csv' : 'md'}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  toast(`Exported ${events.length} change${events.length === 1 ? '' : 's'}.`);
}

function scopeFilters(params) {
  const field = (name, el) => h('label', { class: 'field' }, h('span', { class: 'label', text: name }), el);
  const select = (key, options, fallback, name) => {
    const el = h('select', { class: 'input', 'aria-label': name }, Object.entries(options).map(([v, t]) => h('option', { value: v, selected: (params.get(key) || fallback) === v, text: t })));
    el.addEventListener('change', () => { location.hash = scopeLink(params, { [key]: el.value === fallback ? null : el.value }); });
    return field(name, el);
  };
  // Two on/off filters, as pressed buttons in one segmented group.
  const check = (key, text, on) => {
    const el = h('button', { type: 'button', 'aria-pressed': String(on) }, text);
    el.addEventListener('click', () => { location.hash = scopeLink(params, { [key]: !on === (key === 'scope') ? null : (key === 'scope' ? 'any' : '1') }); });
    return el;
  };
  const search = h('input', { class: 'input', type: 'search', value: params.get('q') || '', placeholder: 'Search assets, programs, groups', spellcheck: 'false', 'aria-label': 'Search' });
  const form = h('form', { class: 'scope-filters', role: 'search', 'aria-label': 'Filter scope changes' },
    h('label', { class: 'search scope-search' }, icon('search', { size: 14 }), search),
    select('period', Object.fromEntries(Object.entries(PERIODS).map(([k, [t]]) => [k, t])), '7d', 'Period'),
    select('platform', { all: 'All platforms', ...Object.fromEntries(ADAPTERS.filter((a) => a.agent.watch).map((a) => [a.id, a.label])) }, 'all', 'Platform'),
    select('type', { all: 'All asset types', ...ASSET_TYPES }, 'all', 'Asset type'),
    select('vis', { all: 'Private and public', private: 'Private', public: 'Public' }, 'all', 'Programs'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Only' }, check('scope', 'In scope only', params.get('scope') !== 'any'), check('bounty', 'Bounty only', params.get('bounty') === '1')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    location.hash = scopeLink(params, { q: search.value.trim() || null });
  });
  search.addEventListener('search', () => { if (!search.value) location.hash = scopeLink(params, { q: null }); });
  return form;
}

async function scopeView(params) {
  const p = (k) => params.get(k);
  const kind = SCOPE_KINDS[p('kind')] ? p('kind') : 'new';
  const period = PERIODS[p('period')] ? p('period') : '7d';
  const [pf, ph] = (p('program') || '').split(':');
  const filters = {
    since: new Date(Date.now() - PERIODS[period][1] * 86_400_000).toISOString(),
    platform: getAdapter(pf) ? pf : getAdapter(p('platform')) ? p('platform') : undefined,
    handle: getAdapter(pf) && ph ? ph : undefined,
    categories: ASSET_TYPES[p('type')] ? [p('type')] : undefined,
    visibility: ['public', 'private'].includes(p('vis')) ? p('vis') : undefined,
    in_scope_only: p('scope') !== 'any',
    bounty_only: p('bounty') === '1',
    query: p('q') || undefined,
  };

  const lede = 'New and changed scope across every program you can submit to, dated by the platforms. Copy an asset to start on it.';
  if (!agent.settings.agentEnabled) {
    return h('div', { class: 'page' }, pageHead({ title: 'Scope', lede }),
      h('div', { class: 'panel' }, empty('target', 'Scope watch reads your programs through this browser', `It needs agent access to ${ADAPTERS.map((a) => a.label).join(' and ')}.`,
        button('Turn on agent access', () => enableAgents(true)))));
  }

  const data = await call('scope:list', { filters });
  const st = data.status;
  const running = st.state === 'running';
  const checked = Object.values(st.platforms).some((x) => x.watching_since);
  const counts = Object.fromEntries(Object.entries(SCOPE_KINDS).map(([k, v]) => [k, v.kinds ? data.events.filter((e) => v.kinds.includes(e.kind)).length : data.events.length]));
  const events = SCOPE_KINDS[kind].kinds ? data.events.filter((e) => SCOPE_KINDS[kind].kinds.includes(e.kind)) : data.events;

  const check = h('button', { class: 'btn btn--primary', type: 'button', disabled: running, 'aria-busy': running ? 'true' : null }, h('span', { text: running ? 'Checking' : 'Check now' }));
  check.addEventListener('click', () => checkNow(check));
  const auto = h('a', { class: 'btn btn--plain', href: '#/settings?focus=scope-watch' }, data.watch ? everyText(data.every) : 'Auto-check off');
  const head = pageHead({
    title: 'Scope',
    lede,
    side: h('div', { class: 'page-actions' }, auto, check),
  });
  if (running) watchScope();

  if (!checked && !data.events.length) {
    return h('div', { class: 'page' }, head, scopeStatusLine(st), h('div', { class: 'panel' },
      empty('target', running ? 'Checking every program for the first time' : 'No scope checked yet',
        'The first check reads every program you can submit to: about a minute on HackerOne and 10 on Bugcrowd, which allows one request a second. It lists what the platforms added in the last 30 days.')));
  }

  const kinds = segments('Kind of change', Object.entries(SCOPE_KINDS).map(([k, v]) => ({
    text: v.label, href: scopeLink(params, { kind: k === 'new' ? null : k }), current: k === kind, n: counts[k],
  })));
  const targets = newTargets(events);
  const copyAllTargets = targets.length ? h('button', { class: 'btn btn--sm', type: 'button', title: 'New in-scope hosts, URLs, APIs and IP ranges in this list, one per line' }, `Copy ${targets.length} new target${targets.length === 1 ? '' : 's'}`) : null;
  copyAllTargets?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(targets.join('\n'));
    toast(`Copied ${targets.length} new in-scope target${targets.length === 1 ? '' : 's'}, one per line.`);
  });
  const exporter = events.length ? h('details', { class: 'menu' },
    h('summary', { class: 'btn btn--sm' }, 'Export'),
    h('div', { class: 'menu-pop panel', role: 'group', 'aria-label': 'Export the changes in this list' },
      ...[['csv', 'CSV, for a spreadsheet'], ['md', 'Markdown, for notes or an agent']].map(([f, t]) => {
        const b = h('button', { class: 'item', type: 'button' }, t);
        b.addEventListener('click', (e) => { e.target.closest('details').open = false; exportChanges(events, f); });
        return b;
      }))) : null;

  const groups = new Map();
  for (const e of events) {
    const key = `${e.platform}:${e.program}`;
    if (!groups.has(key)) groups.set(key, { platform: e.platform, program: e.program, program_name: e.program_name, program_url: e.program_url, visibility: e.visibility, counts: {}, events: [] });
    const g = groups.get(key);
    g.counts[e.kind] = (g.counts[e.kind] || 0) + 1;
    g.events.push(e);
  }
  // A new program leads its own group. Muted programs go to the end of the list.
  for (const g of groups.values()) g.events.sort((x, y) => y.kind.startsWith('program_') - x.kind.startsWith('program_'));
  const mutedKeys = new Set(scopeNotify(agent.settings).muted);
  const list = [...groups.values()].sort((a, b) => mutedKeys.has(`${a.platform}:${a.program}`) - mutedKeys.has(`${b.platform}:${b.program}`));
  const one = Boolean(filters.handle);
  const PROGRAMS_PER_PAGE = limit(agent.settings, 'pageSize');
  const page = Math.max(1, Number(p('page')) || 1);
  const shown = list.slice((page - 1) * PROGRAMS_PER_PAGE, page * PROGRAMS_PER_PAGE);
  const back = one ? h('a', { class: 'link link--muted back', href: scopeLink(params, { program: null }) }, arrow('back'), h('span', { text: 'All programs' })) : null;

  const body = list.length
    ? h('div', { class: 'programs' }, shown.map((g) => programBlock(g, params, { all: one })))
    : h('div', { class: 'panel' }, empty('target',
      `Nothing ${SCOPE_KINDS[kind].label.toLowerCase() === 'all' ? '' : `${SCOPE_KINDS[kind].label.toLowerCase()} `}in ${PERIODS[period][0].toLowerCase()}`,
      'Try a longer period, or clear the filters.',
      h('a', { class: 'btn', href: '#/scope' }, 'Clear filters')));
  const pages = Math.ceil(list.length / PROGRAMS_PER_PAGE);
  const pager = pages > 1 ? h('div', { class: 'pager' },
    h('span', { text: `Programs ${(page - 1) * PROGRAMS_PER_PAGE + 1}–${Math.min(page * PROGRAMS_PER_PAGE, list.length)} of ${list.length}` }),
    h('nav', { 'aria-label': 'Pages' },
      h('a', { class: 'btn btn--sm', href: scopeLink(params, { page: String(page - 1) }), hidden: page <= 1 }, arrow('back'), h('span', { text: 'Newer' })),
      h('a', { class: 'btn btn--sm', href: scopeLink(params, { page: String(page + 1) }), hidden: page >= pages }, h('span', { text: 'Older' }), arrow('next')))) : null;
  const capped = data.total > data.events.length ? h('p', { class: 'note', text: `Showing the newest ${data.events.length} of ${data.total} changes. Narrow the filters to see the rest.` }) : null;
  return h('div', { class: 'page page--wide' }, head, scopeStatusLine(st), back,
    h('div', { class: 'toolbar' }, kinds, h('div', { class: 'toolbar-end' }, copyAllTargets, exporter)), scopeFilters(params), capped, body, pager);
}

// ---------------------------------------------------------------- activity

async function activityView(params) {
  const all = await call('activity:list');
  const errors = params.get('errors') === '1';
  const list = errors ? all.filter((e) => !e.ok) : all;
  const limit = Math.max(50, Number(params.get('show')) || 50);
  const head = pageHead({ title: 'Activity', lede: 'Every operation an agent ran through this browser. Report text is never logged.' });
  const filters = h('div', { class: 'toolbar' }, segments('Filter activity', [
    { text: 'All', href: '#/activity', current: !errors, n: all.length },
    { text: 'Errors', href: '#/activity?errors=1', current: errors, n: all.filter((e) => !e.ok).length },
  ]));
  if (!list.length) {
    return h('div', { class: 'page' }, head, filters, h('div', { class: 'panel' }, empty('activity', errors ? 'No errors' : 'No activity yet', 'Operations show up here as soon as an agent connects.')));
  }
  return h('div', { class: 'page page--wide' }, head, filters,
    h('div', { class: 'panel table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['When', 'Agent', 'Operation', 'Program', 'Result'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, list.slice(0, limit).map((e) => h('tr', {},
        h('td', { class: 'when' }, h('time', { datetime: e.at, title: when(e.at), text: ago(e.at) })),
        h('td', { text: e.client }),
        h('td', { class: 'op', text: e.op }),
        h('td', {}, e.platform ? label(e.platform) : '', e.program ? [e.platform ? ' · ' : '', h('span', { class: 'mono', text: e.program })] : null),
        h('td', { class: 'result' }, e.ok ? h('span', { class: 'muted', text: e.detail || `${e.ms} ms` }) : h('span', { class: 'badge', dataset: { tone: 'bad' }, text: 'Failed' }), !e.ok && e.detail ? h('span', { class: 'result-detail', text: e.detail }) : null)))))),
    list.length > limit ? h('div', { class: 'pager' }, h('span', { text: `${limit} of ${list.length}` }),
      h('a', { class: 'btn btn--sm', href: `#/activity?${errors ? 'errors=1&' : ''}show=${limit + 50}` }, 'Show more')) : null);
}

// ---------------------------------------------------------------- settings

// How the choices of each limit read in a menu.
const everyText = (m) => (m === 1440 ? 'Once a day' : m % 60 ? `Every ${m} minutes` : m === 60 ? 'Every hour' : `Every ${m / 60} hours`);
const keepText = (d) => (d === 0 ? 'Never' : d === 365 ? 'After a year' : `After ${d} days`);
const CHOICE_TEXT = {
  activityLimit: (n) => `Last ${n.toLocaleString('en-US')}`,
  watchMinutes: everyText,
  scopeKeepDays: (d) => (d === 365 ? 'A year' : `${d} days`),
  draftsKeepDays: keepText,
  pageSize: (n) => `${n} per page`,
};

async function setPreference(patch, message) {
  agent.settings = await call('settings:preferences', { patch });
  if (message) toast(message);
  render();
}

// A menu for one limit: its choices, the current one selected, saved as soon as it changes.
function limitMenu(key, name, message) {
  const current = limit(agent.settings, key);
  const el = h('select', { class: 'input limit', 'aria-label': name }, LIMITS[key].choices.map((v) => h('option', { value: String(v), selected: v === current, text: CHOICE_TEXT[key](v) })));
  el.addEventListener('change', () => {
    const v = Number(el.value);
    busy(el, () => setPreference({ [key]: v }, message(v)));
  });
  return el;
}

// Which new scope notifies: bounty only, some asset types, never the muted programs. The Scope
// page lists everything either way.
function notifyFilters(s) {
  const f = scopeNotify(s);
  const off = s.notifyScope === false;
  const bounty = h('input', { type: 'checkbox', class: 'switch', checked: f.bountyOnly, disabled: off, 'aria-label': 'Only bounty-eligible scope notifies' });
  bounty.addEventListener('change', () => setPreference({ scopeNotify: { bountyOnly: bounty.checked } }, bounty.checked ? 'Only bounty-eligible scope notifies you.' : 'Scope with or without a bounty notifies you.'));
  const types = h('div', { class: 'chips', role: 'group', 'aria-label': 'Asset types that notify' },
    [['all', 'All types'], ...CATEGORIES.map((c) => [c, ASSET_TYPES[c] || c])].map(([c, t]) => {
      const on = c === 'all' ? !f.types.length : f.types.includes(c);
      const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(on), disabled: off, 'data-keep': `type:${c}` }, t);
      b.addEventListener('click', () => {
        const next = c === 'all' ? [] : on ? f.types.filter((x) => x !== c) : [...f.types, c];
        setPreference({ scopeNotify: { types: next } }, next.length ? `New ${next.map((x) => (ASSET_TYPES[x] || x).toLowerCase()).join(', ')} scope notifies you.` : 'Every asset type notifies you.');
      });
      return b;
    }));
  const muted = f.muted.map((key) => {
    const [pid, handle] = key.split(':');
    const un = h('button', { class: 'btn btn--plain btn--sm', type: 'button' }, 'Unmute');
    un.addEventListener('click', () => busy(un, () => setMuted(key, false)));
    return h('li', { class: 'muted-row' }, h('span', {}, h('span', { class: 'mono', text: handle }), h('span', { class: 'muted', text: ` · ${label(pid)}` })), un);
  });
  return [
    h('li', { class: 'setting' }, h('div', { class: 'setting-text' }, h('h3', { text: 'Only bounty-eligible scope' }), h('p', {}, 'New programs still notify you.')), bounty),
    h('li', { class: 'setting setting--stack' }, h('div', { class: 'setting-text' }, h('h3', { text: 'Asset types that notify' }), h('p', {}, 'Pick the kinds of asset you test. New programs notify you whatever they hold.')), types),
    h('li', { class: 'setting setting--stack' }, h('div', { class: 'setting-text' }, h('h3', { text: 'Muted programs' }), h('p', {}, muted.length ? 'They never notify you. Their changes stay on the Scope page.' : 'None. Mute a noisy program from its group on the Scope page.')),
      muted.length ? h('ul', { class: 'muted-list' }, muted) : null),
  ];
}

// A group of settings, as the system draws one: a heading, a line on what it is for, a panel.
function section(id, title, text, ...body) {
  return h('section', { class: 'group', id },
    h('div', { class: 'group-head' }, h('h2', { text: title }), text ? h('p', { text }) : null),
    body);
}

function setupSection() {
  const s = agent.settings;
  const c = agent.connection.state;
  const installed = s.agentEnabled && ['connected', 'disconnected', 'connecting'].includes(c);
  const used = agent.lastClient;
  const step = (done, n, title, text, extra) => h('li', { class: 'step', dataset: { done: String(Boolean(done)) } },
    h('span', { class: 'step-n', 'aria-label': done ? 'Done' : `Step ${n}` }, done ? icon('check', { size: 12 }) : String(n)),
    h('div', { class: 'step-body' }, h('h3', { text: title }), h('p', {}, text), extra));
  const turnOn = s.agentEnabled ? null : button('Turn on agent access', () => enableAgents(true), { small: true });
  return section('connect', 'Connect an agent', `Agents on this computer use this browser's ${ADAPTERS.map((a) => a.label).join(' and ')} sessions. Filing waits for you.`,
    h('ol', { class: 'panel list steps' },
      step(s.agentEnabled, 1, 'Turn on agent access', 'The browser asks for the permissions once.', turnOn),
      step(installed, 2, 'Install the bridge', installed ? 'Installed and connected to this browser.' : c === 'host_missing' ? 'Not found yet. Run this once, then come back.' : 'Run this once.', installed ? null : command('npx @principlebreach/scopedown-mcp install')),
      step(used, 3, 'Add ScopeDown to your harness', used ? `Last request from ${used.client} ${ago(used.at)}.` : 'Claude Code shown. Any MCP client can run the same server over stdio.', command('claude mcp add scopedown -- npx -y @principlebreach/scopedown-mcp'))));
}

function platformBlurb(a) {
  const parts = ['Scope and policy', `${/^[A-Z]{2,}$/.test(a.weaknessLabel) ? a.weaknessLabel : a.weaknessLabel.toLowerCase()} lookup`, 'your reports', 'drafts'];
  if (a.agent.disclosed) parts.splice(2, 0, 'disclosed reports');
  parts.push(a.agent.file ? 'filing after you approve' : `finishing in ${a.label}'s form`);
  return `${parts.join(', ')}.`;
}

async function enableAgents(on) {
  if (on && !(await ext.permissions.request(AGENT_PERMISSIONS))) {
    toast('Agent access needs those permissions.', { tone: 'error' });
    return render();
  }
  await call('agent:enable', { enabled: on });
  toast(on ? 'Agent access is on.' : 'Agent access is off.');
  setTimeout(render, 600);
  return render();
}

async function settingsView() {
  const s = agent.settings;
  const c = agent.connection;
  const sw = (checked, onChange, name, disabled = false) => {
    const el = h('input', { type: 'checkbox', class: 'switch', checked, disabled, 'aria-label': name });
    el.addEventListener('change', () => onChange(el.checked));
    return el;
  };
  const setting = (title, text, control) => h('li', { class: 'setting' }, h('div', { class: 'setting-text' }, h('h3', { text: title }), text ? h('p', {}, text) : null), control);
  const [connText, connTone] = CONNECTION[s.agentEnabled ? c.state : 'off'] || [c.state, ''];

  const access = section('access', 'Agent access', 'What agents may reach through this browser, signed in as you.',
    h('ul', { class: 'panel list settings' },
      setting('Agent access', h('span', { class: 'status', dataset: { tone: connTone }, title: c.error || '', text: connText }), sw(s.agentEnabled, enableAgents, 'Agent access')),
      ADAPTERS.map((a) => setting(a.label, platformBlurb(a), sw(s.platforms[a.id] !== false, async (on) => {
        await call('agent:platform', { platform: a.id, enabled: on });
        toast(`${a.label} ${on ? 'allowed' : 'blocked'} for agents.`);
      }, a.label, !s.agentEnabled)))));

  const fileable = ADAPTERS.filter((a) => a.agent.file);
  const platformPick = h('select', { class: 'input', 'aria-label': 'Platform' }, fileable.map((a) => h('option', { value: a.id, text: a.label })));
  const handle = h('input', { class: 'input', placeholder: 'Program handle, e.g. my_sandbox', spellcheck: 'false', 'aria-label': 'Program handle' });
  const addBtn = h('button', { class: 'btn', type: 'submit' }, 'Add');
  const autoForm = h('form', { class: 'inline-form' }, fileable.length > 1 ? platformPick : null, handle, addBtn);
  autoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = getAdapter(platformPick.value);
    const value = handle.value.trim().replace(/^https?:\/\/[^/]+\//, '').replace(/[/?#].*$/, '');
    if (!/^[\w.-]{1,120}$/.test(value)) return toast('Enter a program handle.', { tone: 'error' });
    const r = await dialog({ title: `Auto-submit for ${value}?`, body: `Drafts for this ${a.label} program are filed the moment an agent writes them, without your review.`, confirm: 'Turn on auto-submit', tone: 'danger' });
    if (r.action !== 'confirm') return;
    await call('agent:autosubmit', { key: `${a.id}:${value}`, enabled: true });
    toast(`Auto-submit is on for ${value}.`);
    render();
  });
  const autoRows = s.autoSubmit.map((key) => {
    const [pid, ph] = key.split(':');
    const rm = h('button', { class: 'btn btn--plain btn--sm', type: 'button' }, 'Remove');
    rm.addEventListener('click', async () => { await call('agent:autosubmit', { key, enabled: false }); toast('Auto-submit removed.'); render(); });
    return setting(ph, label(pid), rm);
  });
  const auto = section('auto-submit', 'Auto-submit', `Drafts for these programs are filed without your review. Meant for your own sandbox programs. Only on ${fileable.map((a) => a.label).join(', ')}, for programs without custom report fields.`,
    h('div', { class: 'panel' },
      autoRows.length ? h('ul', { class: 'list settings' }, autoRows) : h('p', { class: 'panel-note', text: 'No programs. Every draft waits for you.' }),
      autoForm));

  const every = limit(s, 'watchMinutes');
  const watchOn = sw(Boolean(s.scopeWatch), async (on) => {
    await call('scope:auto', { enabled: on });
    toast(on ? `Scope is checked ${everyText(every).toLowerCase()}.` : 'Scope is checked only when you or an agent ask.');
  }, 'Check scope automatically', !s.agentEnabled);
  const scopeWatch = section('scope-watch', 'Scope watch', 'Finds new and changed scope on every program you can submit to.',
    h('ul', { class: 'panel list settings' },
      setting('Check automatically', 'In a background tab. Bugcrowd gets one request a second, and each public engagement is checked at most every 2 hours.', watchOn),
      setting('How often', 'Bugcrowd takes about 10 minutes for 300 engagements, so checks start at every half hour.',
        limitMenu('watchMinutes', 'How often scope is checked', (v) => `Scope is checked ${everyText(v).toLowerCase()} while automatic checks are on.`)),
      setting('Notify about new scope', 'A notification when a check finds new in-scope assets or programs.',
        sw(s.notifyScope !== false, (on) => setPreference({ notifyScope: on }, on ? 'New scope notifies you.' : 'New scope stays on the Scope page.'), 'Notify about new scope')),
      notifyFilters(s),
      setting('Keep changes for', 'Older changes are dropped after each check, and never more than the newest 20,000.',
        limitMenu('scopeKeepDays', 'How long scope changes are kept', (v) => `Scope changes are kept for ${CHOICE_TEXT.scopeKeepDays(v).toLowerCase()}.`))));

  const reviewing = section('drafts-settings', 'Drafts', 'How drafts reach you, and how long finished ones stay.',
    h('ul', { class: 'panel list settings' },
      setting('Notify when a draft waits for you', 'A notification when an agent writes a draft. The toolbar icon shows the count either way.',
        sw(s.notifyDrafts !== false, (on) => setPreference({ notifyDrafts: on }, on ? 'New drafts notify you.' : 'New drafts show only in the console and on the icon.'), 'Notify when a draft waits for you')),
      setting('Delete finished drafts', 'Filed, rejected and handed-off drafts, with their files, once they have not changed for this long. Nothing on the platforms changes.',
        limitMenu('draftsKeepDays', 'When finished drafts are deleted', (v) => (v ? `Finished drafts are deleted ${keepText(v).toLowerCase()}.` : 'Finished drafts stay until you delete them.'))),
      setting('Drafts per page', 'Also the number of programs per page on Scope.',
        limitMenu('pageSize', 'Drafts per page', (v) => `${v} per page.`))));

  const clearLog = h('button', { class: 'btn btn--sm', type: 'button', text: 'Clear' });
  clearLog.addEventListener('click', async () => {
    const r = await dialog({ title: 'Clear the activity log?', confirm: 'Clear', tone: 'danger' });
    if (r.action === 'confirm') { await call('activity:clear'); toast('Activity cleared.'); }
  });
  const finished = drafts.filter((d) => ['submitted', 'rejected', 'handed_off'].includes(d.status)).length;
  const clearDrafts = h('button', { class: 'btn btn--sm', type: 'button', text: 'Delete finished', disabled: !finished });
  clearDrafts.addEventListener('click', async () => {
    const r = await dialog({ title: `Delete ${finished} finished draft${finished === 1 ? '' : 's'}?`, body: 'Filed, rejected and handed-off drafts are removed from ScopeDown with their files. Nothing on the platforms changes.', confirm: 'Delete', tone: 'danger' });
    if (r.action === 'confirm') { const n = await call('drafts:clear-finished'); toast(`Deleted ${n} drafts.`); render(); }
  });
  const clearScope = h('button', { class: 'btn btn--sm', type: 'button', text: 'Clear' });
  clearScope.addEventListener('click', async () => {
    const r = await dialog({ title: 'Clear the scope history?', body: 'The changes found so far and the stored copy of each program\'s scope are removed. The next check starts a new baseline and lists what the platforms added in the last 30 days.', confirm: 'Clear scope history', tone: 'danger' });
    if (r.action === 'confirm') { await call('scope:reset'); toast('Scope history cleared.'); }
  });
  const logSize = limit(s, 'activityLimit');
  const data = section('data', 'Data', 'Kept in this browser profile.',
    h('ul', { class: 'panel list settings' },
      setting('Activity log', `The operations agents ran, newest first. It keeps the last ${logSize.toLocaleString('en-US')}.`,
        h('span', { class: 'setting-controls' }, limitMenu('activityLimit', 'Operations kept in the activity log', (v) => `The activity log keeps the last ${v.toLocaleString('en-US')} operations.`), clearLog)),
      setting('Drafts', `${drafts.length} draft${drafts.length === 1 ? '' : 's'}, ${finished} finished.`, clearDrafts),
      setting('Scope history', 'What the scope watch found, and its copy of each program\'s scope. Clearing starts a new baseline.', clearScope)));

  return h('div', { class: 'page' },
    pageHead({ title: 'Settings', lede: "What agents may do with this browser's access." }),
    access, setupSection(), reviewing, scopeWatch, auto, data);
}

// ---------------------------------------------------------------- live updates

$('#version').textContent = `Version ${ext.runtime.getManifest().version}`;
let pending = null;
ext.storage.onChanged.addListener((changes) => {
  if (changes.whatsNew) news = changes.whatsNew.newValue || null;
  if (!changes.drafts_changed && !changes.settings && !changes.connection && !changes.activity && !changes.whatsNew) return;
  if (editing) return;
  clearTimeout(pending);
  pending = setTimeout(render, 120);
});

// Leaving a page with unsaved edits asks first; saying no puts the address back.
let currentHash = location.hash;
window.addEventListener('hashchange', async () => {
  if (location.hash === currentHash) return;
  if (dirty && !(await leaveEdit())) {
    history.replaceState(null, '', currentHash);
    return;
  }
  currentHash = location.hash;
  editing = null;
  dirty = false;
  render({ navigated: true });
});
window.addEventListener('beforeunload', (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = '';
});

// ---------------------------------------------------------------- keys

const KEYS = [
  ['Anywhere', [['?', 'This list'], ['g d', 'Drafts'], ['g s', 'Scope'], ['g a', 'Activity'], ['g ,', 'Settings']]],
  ['Drafts', [['j / k', 'Next or previous draft'], ['x', 'Select the draft'], ['Enter', 'Open it'], ['/', 'Search']]],
  ['A draft', [['j / k', 'Next or previous draft'], ['e', 'Edit'], ['s', 'Submit'], ['r', 'Reject'], ['Esc', 'Back to the list'], ['\u2318 \u21b5', 'Save an edit']]],
  ['Scope', [['/', 'Search']]],
];

function showKeys() {
  if (document.querySelector('dialog[open]')) return;
  dialog({
    title: 'Keyboard shortcuts',
    body: h('div', { class: 'keys' }, KEYS.map(([where, list]) => h('section', {}, h('h3', { class: 'label', text: where }),
      h('dl', {}, list.map(([k, t]) => [h('dt', {}, k.split(' ').map((c) => (c === '/' && k.length > 1 ? ' or ' : h('kbd', { text: c })))), h('dd', { text: t })]))))),
    confirm: 'Done',
    cancel: null,
  });
}
$('#shortcuts').addEventListener('click', showKeys);

// Moves focus along the draft rows, or to the next draft when one is open.
function stepDraft(dir) {
  const { parts } = route();
  if (parts[0] !== 'drafts') return;
  if (parts[1]) {
    const at = lastList.indexOf(parts[1]);
    const to = lastList[at + dir];
    if (at >= 0 && to) location.hash = `#/drafts/${to}`;
    return;
  }
  const rows = [...document.querySelectorAll('.item.draft')];
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement);
  rows[Math.min(rows.length - 1, Math.max(0, at < 0 ? 0 : at + dir))].focus();
}

let pendingG = 0;
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
  if (document.querySelector('dialog[open]') || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const { parts } = route();
  const key = e.key;
  // "g" then a letter jumps to a section.
  if (Date.now() - pendingG < 1200) {
    pendingG = 0;
    const to = { d: 'drafts', s: 'scope', a: 'activity', ',': 'settings' }[key];
    if (to) { e.preventDefault(); location.hash = `#/${to}`; }
    return;
  }
  if (key === 'g') { pendingG = Date.now(); return; }
  if (key === '?') { e.preventDefault(); showKeys(); return; }
  if (key === '/') {
    const search = document.querySelector('.scope-search input, .toolbar-end .search input');
    if (search) { e.preventDefault(); search.focus(); search.select(); }
    return;
  }
  if (key === 'j' || key === 'k') { e.preventDefault(); stepDraft(key === 'j' ? 1 : -1); return; }
  if (parts[0] === 'drafts' && !parts[1] && key === 'x') {
    const row = document.activeElement?.closest?.('.draft-li');
    row?.querySelector('.check')?.click();
    return;
  }
  if (parts[0] === 'drafts' && parts[1] && !editing) {
    const byText = (t) => [...document.querySelectorAll('.inspector button')].find((b) => b.textContent.trim() === t && !b.disabled);
    if (key === 'Escape') { location.hash = '#/drafts'; return; }
    if (key === 'e') byText('Edit')?.click();
    if (key === 'r') byText('Reject')?.click();
    if (key === 's') (byText('Submit report') || byText('Retry submit'))?.click();
  }
});

ext.storage.local.get('whatsNew').then(({ whatsNew }) => {
  if (!whatsNew) return;
  news = whatsNew;
  if (WHATS_NEW.length) render();
}).catch(() => {});
// Any action that fails without its own handling still tells the user.
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), { tone: 'error' }));
render();
