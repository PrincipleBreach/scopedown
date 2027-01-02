// Persistent state for the agent bridge: settings and the activity log in browser.storage.local,
// drafts in IndexedDB. Both survive service worker restarts.

import { tx } from './db.js';
import { LIMIT_DEFAULTS, limit } from './limits.js';

const ext = globalThis.browser ?? globalThis.chrome;

// Every read-modify-write of stored state goes through this queue. Agents call in parallel, and
// two writers that each read, change and write back the whole map would drop each other's change.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// Drafts nobody is waiting on any more.
export const FINISHED = ['submitted', 'rejected', 'handed_off'];

export const DEFAULT_SETTINGS = {
  agentEnabled: false,
  // Per-platform switches by adapter id; a platform not listed here is allowed.
  platforms: {},
  // Keys like "hackerone:my_sandbox". Drafts for these programs are filed without review.
  autoSubmit: [],
  // Check every program's scope on a timer and notify about new in-scope assets.
  scopeWatch: false,
  // What the user limits and switches: activityLimit, watchMinutes, scopeKeepDays,
  // draftsKeepDays, notifyDrafts, notifyScope (limits.js).
  ...LIMIT_DEFAULTS,
};

export async function getSettings() {
  const { settings } = await ext.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings, platforms: { ...DEFAULT_SETTINGS.platforms, ...settings?.platforms } };
}

export function setSettings(patch) {
  return serial(async () => {
    const next = { ...(await getSettings()), ...patch };
    await ext.storage.local.set({ settings: next });
    return next;
  });
}

export async function installId() {
  const { install } = await ext.storage.local.get('install');
  if (install) return install;
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  await ext.storage.local.set({ install: id });
  return id;
}

export function logActivity(entry) {
  return serial(async () => {
    const { activity = [] } = await ext.storage.local.get('activity');
    activity.unshift({ at: new Date().toISOString(), ...entry });
    await ext.storage.local.set({ activity: activity.slice(0, limit(await getSettings(), 'activityLimit')) });
  });
}

// Drops the oldest operations past the user's limit, right after it is lowered.
export function trimActivity() {
  return serial(async () => {
    const { activity = [] } = await ext.storage.local.get('activity');
    const keep = limit(await getSettings(), 'activityLimit');
    if (activity.length > keep) await ext.storage.local.set({ activity: activity.slice(0, keep) });
  });
}

export function clearActivity() {
  return serial(() => ext.storage.local.set({ activity: [] }));
}

export async function getActivity() {
  const { activity = [] } = await ext.storage.local.get('activity');
  return activity;
}

// Drafts live in IndexedDB, one record each, with no cap on how many. Each change also writes
// drafts_changed to storage.local, so pages and waiting agents hear about it through
// storage.onChanged.
let legacyChecked = false;

// Before 1.3.0 every draft sat in one storage.local key. Moves them to IndexedDB once.
export function migrateLegacyDrafts() {
  return serial(async () => {
    const { drafts } = await ext.storage.local.get('drafts');
    if (drafts && typeof drafts === 'object') {
      await tx('drafts', 'readwrite', (s) => { for (const d of Object.values(drafts)) if (d?.id) s.put(d); });
      await ext.storage.local.remove('drafts');
    }
    legacyChecked = true;
  });
}

async function ready() {
  if (!legacyChecked) await migrateLegacyDrafts();
}

function changed(id, status) {
  return ext.storage.local.set({ drafts_changed: { id, status: status ?? null, at: Date.now() } });
}

export async function getDrafts() {
  await ready();
  const all = await tx('drafts', 'readonly', (s) => s.getAll());
  return Object.fromEntries(all.map((d) => [d.id, d]));
}

export async function putDraft(draft) {
  await ready();
  await tx('drafts', 'readwrite', (s) => s.put(draft));
  await changed(draft.id, draft.status);
  return draft;
}

// Removes a draft and returns it, so the caller can delete its files.
export async function removeDraft(id) {
  await ready();
  const gone = (await tx('drafts', 'readonly', (s) => s.get(id))) || null;
  await tx('drafts', 'readwrite', (s) => s.delete(id));
  await changed(id, null);
  return gone;
}

export async function getDraft(id) {
  await ready();
  return (await tx('drafts', 'readonly', (s) => s.get(id))) || null;
}

export async function getConnection() {
  const { connection } = await ext.storage.session?.get('connection') ?? await ext.storage.local.get('connection');
  return connection || { state: 'off' };
}

export async function setConnection(connection) {
  const value = { ...connection, at: new Date().toISOString() };
  if (ext.storage.session) await ext.storage.session.set({ connection: value });
  else await ext.storage.local.set({ connection: value });
}
