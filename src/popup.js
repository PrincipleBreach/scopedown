import { detect, ADAPTERS, AGENT_PERMISSIONS, PLAIN_ADDRESS } from './platforms/index.js';
import { build } from './render.js';
import { checkScope } from './agent/scope.js';
import { icon, arrow } from './ui/icons.js';
import { severity } from './ui/severity.js';

const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
const el = (tag, className, text) => Object.assign(document.createElement(tag), className ? { className } : {}, text == null ? {} : { textContent: text });

let result = null; // { program, markdown, filename, targets }

// What Copy Markdown and Save include. Agents always get the whole file.
const DEFAULT_OPTIONS = { outOfScope: true, policy: true, frontMatterOnly: false };
let options = { ...DEFAULT_OPTIONS };
const optionsLoaded = ext.storage.local.get('copyOptions').then((r) => {
  options = { ...DEFAULT_OPTIONS, ...r?.copyOptions };
  paintOptions();
}, () => {});

const AUTH = /\b(401|403)\b|sign ?in|log ?in|logged in|unauthori[sz]ed|session/i;
const STORE_REVIEWS = 'https://chromewebstore.google.com/detail/scopedown/cmckgjmbejafmpngecmdbjilcjnhcagl/reviews';
const LAST_COPY_MAX = 200;
let signInUrl = null;

// Placeholder bars from the HTML, restored when the user retries.
const placeholders = Object.fromEntries(['name', 'sub', 'in', 'out', 'top']
  .map((id) => [id, [...$(id).childNodes].map((n) => n.cloneNode(true))]));

async function targetTab() {
  // ?tab=<id> lets the end-to-end test drive a specific tab; normal use reads the active tab.
  const id = Number(new URLSearchParams(location.search).get('tab'));
  if (id) return ext.tabs.get(id);
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// A tab that is still navigating has no URL yet, so wait for it to finish (10 s max).
function loaded(tab) {
  if (!tab || tab.status !== 'loading') return tab;
  return new Promise((resolve) => {
    const done = (t) => {
      ext.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(t);
    };
    const onUpdated = (id, info, t) => {
      if (id === tab.id && info.status === 'complete') done(t);
    };
    const timer = setTimeout(() => ext.tabs.get(tab.id).then(done, () => done(tab)), 10_000);
    ext.tabs.onUpdated.addListener(onUpdated);
    // Covers a load that finished before the listener was attached.
    ext.tabs.get(tab.id).then((t) => t.status === 'complete' && done(t), () => {});
  });
}

async function run() {
  for (const [id, nodes] of Object.entries(placeholders)) $(id).replaceChildren(...nodes.map((n) => n.cloneNode(true)));
  $('note').hidden = true;
  $('since').hidden = true;
  $('rate').hidden = true;
  result = null;
  checkNow();
  setState('loading');
  const tab = await loaded(await targetTab());
  const url = tab?.url || tab?.pendingUrl;
  const hit = url ? detect(url) : null;
  if (!hit) {
    return notice('unsupported', 'Open a program page', `${ADAPTERS.map((a) => a.label).join(' or ')}, public or private.`);
  }

  let injection;
  try {
    [injection] = await ext.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: hit.adapter.program.fetchInPage,
      args: hit.adapter.program.inPageArgs({ ...hit.target, account: true }),
    });
  } catch (e) {
    return notice('error', 'Could not read this tab', String(e?.message || e), hit.adapter);
  }
  const raw = injection?.result;
  if (!raw || raw.error) {
    return notice('error', 'Could not read this program', raw?.error || 'The page returned no data. Reload it and try again.', hit.adapter);
  }

  await optionsLoaded;
  try {
    const program = hit.adapter.program.normalize(raw, { fetchedAt: new Date().toISOString() });
    show(program, build(program, { parse, omit: omitFor(options) }), raw.account);
  } catch (e) {
    notice('error', 'Could not format this program', String(e?.message || e));
  }
}

// account: the signed-in hunter's { email_alias } when the page could read it. The Markdown keeps
// the generic form, since the file is often shared; only the popup shows the real address.
function show(p, out, account = null) {
  result = {
    program: p,
    markdown: out.markdown,
    targets: out.targets,
    filename: `${p.platform}-${safe(p.handle || p.name)}.md`,
  };

  $('name').textContent = p.name;
  $('name').title = p.name;
  // Submissions only get a mention when they are not open.
  const closed = p.status && !/^(open|in progress)$/i.test(p.status) ? cap(p.status.toLowerCase()) : null;
  $('sub').textContent = [p.platformName, p.visibility ? cap(p.visibility) : null, closed].filter(Boolean).join(' · ');
  $('note').hidden = true;
  $('in').textContent = out.inScope;
  $('out').textContent = out.outScope;
  $('top').textContent = out.topReward ? out.topReward.label : (p.bounties === false ? 'None' : '-');

  // The page's answer is shown only as a plain address (the rule agents get in ops.js), and only
  // where the rule names that same alias domain.
  const alias = typeof account?.email_alias === 'string' && PLAIN_ADDRESS.test(account.email_alias) ? account.email_alias : null;
  const domain = alias ? alias.slice(alias.lastIndexOf('@')).toLowerCase() : null;
  const rules = out.rules.filter((r) => r.short.mono).map((r) => (
    domain && r.short.key === 'Email' && r.short.value.toLowerCase().endsWith(domain)
      ? { ...r, short: { ...r.short, value: alias } }
      : r));
  $('rules').replaceChildren(...rules.map(ruleRow));
  $('rules-wrap').hidden = !rules.length;

  paintMarkdown(out.markdown);
  $('toggle-preview').disabled = false;

  $('copy').disabled = false;
  $('download').disabled = false;
  $('targets').disabled = !out.targets.length;
  const targetsLabel = out.targets.length ? `Copy ${out.targets.length} targets, one per line (T)` : 'No domains, URLs or IP ranges in scope';
  $('targets').title = targetsLabel;
  if (p.warnings.length) say(`${p.warnings.length} API warning(s) are noted at the top of the file.`);

  // The preview stays open for the next program if it was open for the last one.
  if (localStorage.getItem('preview') === 'open') togglePreview(true);
  setState('ready');
  performance.mark('scopedown:ready');
  checkNow();
  sinceLastCopy(p);
  ratePrompt();
  $('copy').focus();
}

// The Markdown as the current copy options make it: what Copy, Save and the preview use.
function paintMarkdown(markdown) {
  result.markdown = markdown;
  $('size').textContent = `${tokens(markdown)} tokens`;
  $('size').title = `${markdown.length.toLocaleString('en-US')} characters. The token count is an estimate.`;
  $('preview').textContent = markdown;
}

// Copy options.
function omitFor(o) {
  return { outOfScope: !o.outOfScope, policy: !o.policy, body: o.frontMatterOnly };
}

function paintOptions() {
  $('opt-out').checked = options.outOfScope;
  $('opt-policy').checked = options.policy;
  $('opt-front').checked = options.frontMatterOnly;
  $('opt-out').disabled = options.frontMatterOnly;
  $('opt-policy').disabled = options.frontMatterOnly;
  const hint = options.frontMatterOnly ? 'Front matter only'
    : !options.outOfScope && !options.policy ? 'Without out-of-scope assets or policy'
      : !options.outOfScope ? 'Without out-of-scope assets'
        : !options.policy ? 'Without the policy text' : '';
  $('options-hint').textContent = hint;
  $('options-hint').title = hint;
  $('options-hint').hidden = !hint;
}

function setOption(key, on) {
  options = { ...options, [key]: on };
  ext.storage.local.set({ copyOptions: options }).catch(() => {});
  paintOptions();
  if (result) paintMarkdown(build(result.program, { parse, omit: omitFor(options) }).markdown);
}

function toggleOptions(open = $('options').hidden) {
  $('options').hidden = !open;
  $('options-toggle').setAttribute('aria-expanded', String(open));
}

// Scope check: one verdict for whatever is in the field.
const VERDICTS = { in_scope: ['In scope', 'done'], out_of_scope: ['Out of scope', 'bad'], not_listed: ['Not listed', ''] };
const LEVELS = new Set(['critical', 'high', 'medium', 'low', 'none']);
let checkTimer = null;

function checkNow() {
  clearTimeout(checkTimer);
  const value = $('check-input').value.trim();
  const box = $('check-result');
  if (!value || !result) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.replaceChildren(...checkRow(checkScope(result.program.scopes, value)));
  box.hidden = false;
}

function checkRow(r) {
  const [word, tone] = VERDICTS[r.verdict];
  const badge = el('span', 'badge', word);
  if (tone) badge.dataset.tone = tone;
  if (r.verdict === 'in_scope') badge.prepend(icon('check', { size: 12 }));
  const top = el('div', 'check-top');
  top.append(badge);
  if (r.asset) top.append(Object.assign(el('span', 'mono check-asset', r.asset), { title: r.asset }));
  const rows = [top];
  if (r.verdict === 'in_scope' && (r.max_severity || r.bounty != null)) {
    const facts = el('div', 'check-facts');
    if (r.max_severity) {
      const level = String(r.max_severity).toLowerCase();
      const sev = LEVELS.has(level) ? severity(level) : el('span', null, r.max_severity);
      sev.title = 'Max severity';
      const up = el('span', 'check-sev');
      up.append(el('span', 'muted', 'Up to'), sev);
      facts.append(up);
    }
    if (r.bounty != null) facts.append(el('span', 'muted', r.bounty ? 'Bounty eligible' : 'No bounty'));
    rows.push(facts);
  }
  const text = r.note || (r.verdict === 'in_scope' ? null : r.reason);
  if (text) rows.push(el('p', 'muted', text));
  return rows;
}

// Since last copy: what the in-scope list gained or lost since this program was last copied or saved.
function copyKey(p) {
  return `${p.platform}:${p.handle || p.url}`;
}

function inScopeIds(p) {
  return [...new Set(p.scopes.filter((s) => s.inScope).map((s) => s.identifier))];
}

let remembering = Promise.resolve();
function remember() {
  const p = result?.program;
  if (!p) return;
  remembering = remembering.then(async () => {
    const { lastCopy = {}, usage = {} } = await ext.storage.local.get(['lastCopy', 'usage']);
    lastCopy[copyKey(p)] = { at: Date.now(), inScope: inScopeIds(p) };
    const keys = Object.keys(lastCopy);
    if (keys.length > LAST_COPY_MAX) {
      keys.sort((a, b) => lastCopy[a].at - lastCopy[b].at);
      for (const k of keys.slice(0, keys.length - LAST_COPY_MAX)) delete lastCopy[k];
    }
    await ext.storage.local.set({ lastCopy, usage: { ...usage, copies: (usage.copies || 0) + 1 } });
  }).catch(() => {});
}

async function sinceLastCopy(p) {
  const { lastCopy = {} } = await ext.storage.local.get('lastCopy').catch(() => ({}));
  const prev = lastCopy[copyKey(p)];
  const box = $('since');
  if (!prev || result?.program !== p) return;
  const now = inScopeIds(p);
  const before = new Set(prev.inScope);
  const have = new Set(now);
  const added = now.filter((id) => !before.has(id));
  const removed = prev.inScope.filter((id) => !have.has(id));
  const when = copiedOn(prev.at);
  if (!added.length && !removed.length) {
    box.replaceChildren(el('p', null, `No scope changes since you copied it ${when}`));
  } else {
    const assets = (n, what) => `${n} ${what}${n === 1 ? 'asset' : 'assets'}`;
    const change = added.length && removed.length ? `${assets(added.length, 'new in-scope ')} and ${removed.length} removed`
      : added.length ? assets(added.length, 'new in-scope ') : `${assets(removed.length, '')} removed from scope`;
    const text = `${change} since you copied it ${when}`;
    const list = el('ul', 'since-list');
    for (const [label, ids] of [['New', added], ['Removed', removed]]) {
      for (const id of ids) {
        const li = el('li');
        li.append(el('span', 'label', label), Object.assign(el('span', 'mono', id), { title: id }));
        list.append(li);
      }
    }
    const details = el('details');
    details.append(el('summary', null, text), list);
    box.replaceChildren(details);
  }
  box.hidden = false;
}

function copiedOn(at) {
  const d = new Date(at);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'today';
  const opts = { day: 'numeric', month: 'short', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) };
  return `on ${d.toLocaleDateString('en-GB', opts)}`;
}

// A rating request, once, after ten copies, in Chromium browsers only.
async function ratePrompt() {
  if (globalThis.browser?.runtime?.getBrowserInfo) return;
  const { usage = {} } = await ext.storage.local.get('usage').catch(() => ({}));
  $('rate').hidden = !((usage.copies || 0) >= 10 && !usage.rated && !usage.ratingDismissed && $('app').dataset.state === 'ready');
}

async function rateDone(key) {
  const { usage = {} } = await ext.storage.local.get('usage').catch(() => ({}));
  await ext.storage.local.set({ usage: { ...usage, [key]: true } });
  $('rate').hidden = true;
}

function ruleRow(r) {
  const li = document.createElement('li');
  const row = document.createElement('button');
  row.className = 'item rule';
  row.title = `Copy. From the policy: ${r.lines[0].replace(/[*_`]/g, '')}`;
  const k = Object.assign(document.createElement('span'), { className: 'rule-k', textContent: r.short.key });
  const v = Object.assign(document.createElement('span'), { className: 'rule-v', textContent: r.short.value });
  const end = Object.assign(document.createElement('span'), { className: 'item-end item-end--hover', textContent: 'Copy' });
  end.setAttribute('aria-hidden', 'true');
  row.append(k, v, end);
  row.addEventListener('click', () => copyText(r.short.value, row, `Copied ${r.short.key.toLowerCase()} value.`, end));
  li.append(row);
  return li;
}

// An error that reads like a signed-out session offers the platform's sign-in page first.
function notice(state, title, text, adapter) {
  $('sub').textContent = state === 'error' ? 'Error' : 'No program here';
  $('name').textContent = title;
  $('name').title = '';
  $('note').textContent = text;
  $('note').hidden = false;
  $('rules-wrap').hidden = true;
  const auth = state === 'error' && Boolean(adapter?.signIn) && AUTH.test(text);
  signInUrl = auth ? adapter.signIn : null;
  $('sign-in').hidden = !auth;
  if (auth) $('sign-in-label').textContent = `Sign in to ${adapter.label}`;
  $('retry').classList.toggle('btn--primary', !auth);
  $('fix').hidden = state !== 'error';
  setState(state);
  if (state === 'error') $(auth ? 'sign-in' : 'retry').focus();
}

function setState(state) {
  $('app').dataset.state = state;
  $('app').setAttribute('aria-busy', String(state === 'loading'));
  if (state === 'loading') $('fix').hidden = true;
}

async function copyText(text, el, message, labelEl = el.querySelector('.label-text')) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  flash(el, labelEl, labelEl ? 'Copied' : null);
  say(message);
}

// Brief confirmation on the control itself; icon buttons only change their outline.
function flash(el, labelEl, text) {
  const before = labelEl?.textContent;
  el.classList.add('done');
  if (labelEl && text) labelEl.textContent = text;
  clearTimeout(el._flash);
  el._flash = setTimeout(() => {
    el.classList.remove('done');
    if (labelEl && text) labelEl.textContent = before;
  }, 1200);
}

function copyMarkdown() {
  if (result) copyText(result.markdown, $('copy'), 'Markdown copied.').then(remember);
}

function copyTargets() {
  if (result?.targets.length) copyText(`${result.targets.join('\n')}\n`, $('targets'), `${result.targets.length} targets copied.`);
}

function download() {
  if (!result) return;
  const url = URL.createObjectURL(new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: result.filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  flash($('download'), $('download').querySelector('.label-text'), 'Saved');
  say(`Saved ${result.filename}.`);
  remember();
}

function say(text) {
  $('status').textContent = text;
}

function tokens(text) {
  const n = Math.round(text.length / 4);
  return n >= 1000 ? `~${(n / 1000).toFixed(1)}k` : `~${n}`;
}

function togglePreview(open = $('preview-wrap').hidden) {
  $('preview-wrap').hidden = !open;
  $('toggle-preview').setAttribute('aria-expanded', String(open));
  $('toggle-preview').querySelector('.label-text').textContent = open ? 'Hide' : 'Preview';
  localStorage.setItem('preview', open ? 'open' : 'closed');
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function safe(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'program';
}

// Agent access. The popup can close while Chrome shows its permission prompt, so it marks
// the intent first; the background connects as soon as the permissions land.
const AGENT_STATES = {
  connected: 'Connected',
  connecting: 'Connecting',
  host_missing: 'Install the bridge',
  disconnected: 'Waiting for the bridge',
  needs_permission: 'Needs permission',
  off: 'Off',
};

async function agentRefresh() {
  const r = await ext.runtime.sendMessage({ type: 'agent:get' }).catch(() => null);
  if (!r?.ok) return;
  const { settings, connection, waiting } = r.result;
  const state = settings.agentEnabled ? (AGENT_STATES[connection.state] || connection.state) : 'Off';
  $('agent-switch').checked = settings.agentEnabled;
  $('agent-state').textContent = waiting ? `${state} · ${waiting} to review` : state;
  // A bridge that is missing or a permission that was taken away is the one fault shown here.
  const fault = settings.agentEnabled && ['host_missing', 'needs_permission'].includes(connection.state);
  $('agent-state').dataset.tone = fault ? 'bad' : settings.agentEnabled && connection.state === 'connected' ? 'live' : '';
  $('agent-state').title = connection.error || '';
  $('agent-setup').hidden = !(settings.agentEnabled && connection.state === 'host_missing');
}

$('agent-switch').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (on) {
    const asked = ext.permissions.request(AGENT_PERMISSIONS);
    ext.runtime.sendMessage({ type: 'agent:enable', enabled: true });
    if (!(await asked)) await ext.runtime.sendMessage({ type: 'agent:enable', enabled: false });
  } else {
    await ext.runtime.sendMessage({ type: 'agent:enable', enabled: false });
  }
  agentRefresh();
  setTimeout(agentRefresh, 800);
});
$('agent-setup').addEventListener('click', () => copyText($('agent-setup-cmd').textContent, $('agent-setup'), 'Install command copied.', $('agent-setup').querySelector('.cmd-copy')));
agentRefresh();

// The keys that open this popup, as the browser has them now: the user can change them.
ext.commands?.getAll().then((all) => {
  const keys = all.find((c) => c.name === '_execute_action')?.shortcut;
  if (!keys) return;
  // "Alt+Shift+S" elsewhere, "⌥⇧S" on a Mac: one key cap each.
  $('shortcut').replaceChildren(...(keys.includes('+') ? keys.split('+') : [...keys]).map((k) => Object.assign(document.createElement('kbd'), { textContent: k })));
  $('shortcut').hidden = false;
}, () => {});

$('copy').addEventListener('click', copyMarkdown);
$('targets').addEventListener('click', copyTargets);
$('download').addEventListener('click', download);
$('retry').addEventListener('click', run);
$('toggle-preview').addEventListener('click', () => togglePreview());

$('check-search').prepend(icon('search', { size: 14 }));
$('check-input').addEventListener('input', () => {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(checkNow, 120);
});

$('options-toggle').append(icon('chevron', { size: 12 }));
$('options-toggle').addEventListener('click', () => toggleOptions());
$('opt-out').addEventListener('change', (e) => setOption('outOfScope', e.target.checked));
$('opt-policy').addEventListener('change', (e) => setOption('policy', e.target.checked));
$('opt-front').addEventListener('change', (e) => setOption('frontMatterOnly', e.target.checked));

$('sign-in').append(arrow('out'));
$('sign-in').addEventListener('click', async () => {
  if (!signInUrl) return;
  await ext.tabs.create({ url: signInUrl });
  window.close();
});

$('rate-x').append(icon('x', { size: 14 }));
$('rate-go').addEventListener('click', async () => {
  await rateDone('rated');
  await ext.tabs.create({ url: STORE_REVIEWS });
});
$('rate-x').addEventListener('click', async () => {
  await rateDone('ratingDismissed');
  $('copy').focus();
});

// Keys: Enter or C copies Markdown, T copies targets, D saves, P toggles the preview, R retries,
// / checks a target, Esc clears the check field, closes the options, then closes the popup.
// None of them fire while a field or switch has focus.
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const field = e.target instanceof Element && e.target.matches('input, textarea, select');
  if (e.key === 'Escape') {
    if (e.target === $('check-input') && $('check-input').value) {
      e.preventDefault();
      $('check-input').value = '';
      return checkNow();
    }
    if (!$('options').hidden && (e.target === $('options-toggle') || $('options').contains(e.target))) {
      toggleOptions(false);
      return $('options-toggle').focus();
    }
    return window.close();
  }
  if (e.target === $('check-input') && e.key === 'Enter') {
    e.preventDefault();
    return checkNow();
  }
  if (field || e.repeat) return;
  const inPreview = e.target === $('preview');
  const onControl = e.target instanceof HTMLButtonElement || e.target.tagName === 'A' || e.target.tagName === 'SUMMARY';
  const ready = $('app').dataset.state === 'ready';
  if (e.key === '/' && ready) {
    e.preventDefault();
    return $('check-input').focus();
  }
  if (e.key === 'Enter' && ready && !onControl && !inPreview) {
    e.preventDefault();
    copyMarkdown();
  }
  if (inPreview) return;
  const key = e.key.toLowerCase();
  if (key === 'c' && ready) copyMarkdown();
  if (key === 't' && ready) copyTargets();
  if (key === 'd' && ready) download();
  if (key === 'p' && ready) togglePreview();
  if (key === 'r' && !$('fix').hidden) run();
});

run();
