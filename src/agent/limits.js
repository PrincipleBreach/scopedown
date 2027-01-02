// How much ScopeDown keeps and how often it checks, as the user sets them in the console. Each
// limit has a fixed set of choices; the background takes only those, whatever a page sends.

import { CATEGORIES } from './assets.js';

export const LIMITS = {
  // Operations kept in the activity log, newest first.
  activityLimit: { choices: [100, 300, 1000, 5000], fallback: 300 },
  // Minutes between scheduled scope checks. Bugcrowd's first check takes about 10 minutes at one
  // request a second, so nothing shorter than half an hour.
  watchMinutes: { choices: [30, 60, 180, 360, 720, 1440], fallback: 30 },
  // Days the scope watch keeps the changes it found.
  scopeKeepDays: { choices: [30, 90, 180, 365], fallback: 180 },
  // Days after which filed, rejected and handed-off drafts are deleted with their files. 0: never.
  draftsKeepDays: { choices: [0, 30, 90, 365], fallback: 0 },
  // Drafts, and programs on the Scope page, shown per page in the console.
  pageSize: { choices: [20, 50, 100], fallback: 20 },
};

// On/off preferences that go with them.
export const SWITCHES = ['notifyDrafts', 'notifyScope'];

// Which new scope notifies: only bounty-eligible assets, only some asset types (empty: all),
// and never the muted programs ("platform:handle"). The Scope page lists everything either way.
export const SCOPE_NOTIFY_DEFAULT = { bountyOnly: false, types: [], muted: [] };
const MAX_MUTED = 500;

export const LIMIT_DEFAULTS = {
  ...Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => [k, v.fallback])),
  ...Object.fromEntries(SWITCHES.map((k) => [k, true])),
  scopeNotify: SCOPE_NOTIFY_DEFAULT,
};

export function scopeNotify(settings) {
  return { ...SCOPE_NOTIFY_DEFAULT, ...settings?.scopeNotify };
}

// Whether a new scope event passes the user's notification filters.
export function notifies(settings, e) {
  const f = scopeNotify(settings);
  if (f.muted.includes(`${e.platform}:${e.program}`)) return false;
  if (e.kind === 'program_added') return true;
  if (f.bountyOnly && e.bounty !== true) return false;
  return !f.types.length || f.types.includes(e.category);
}

// A scopeNotify value from a page, checked field by field. Throws on anything else.
export function cleanScopeNotify(value) {
  const v = value || {};
  const keys = Object.keys(v);
  if (keys.some((k) => !(k in SCOPE_NOTIFY_DEFAULT))) throw new Error('scopeNotify takes bountyOnly, types and muted.');
  if ('bountyOnly' in v && typeof v.bountyOnly !== 'boolean') throw new Error('bountyOnly must be true or false.');
  if ('types' in v && !(Array.isArray(v.types) && v.types.every((t) => CATEGORIES.includes(t)))) throw new Error(`types must list asset types from: ${CATEGORIES.join(', ')}.`);
  if ('muted' in v && !(Array.isArray(v.muted) && v.muted.length <= MAX_MUTED && v.muted.every((m) => typeof m === 'string' && /^[a-z0-9_-]{1,40}:[\w.-]{1,120}$/i.test(m)))) throw new Error('muted must list programs as platform:handle.');
  return { ...(v.types ? { types: [...new Set(v.types)] } : {}), ...('bountyOnly' in v ? { bountyOnly: v.bountyOnly } : {}), ...(v.muted ? { muted: [...new Set(v.muted)] } : {}) };
}

// A stored value that is not one of the choices (an older version, a hand edit) reads as the fallback.
export function limit(settings, key) {
  const v = settings?.[key];
  return LIMITS[key].choices.includes(v) ? v : LIMITS[key].fallback;
}

// The part of a patch that is a valid limit or switch. Throws on anything else, so a page cannot
// write other settings through this door.
export function cleanPreferences(patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (LIMITS[k]) {
      if (!LIMITS[k].choices.includes(v)) throw new Error(`${k} must be one of ${LIMITS[k].choices.join(', ')}.`);
      out[k] = v;
    } else if (SWITCHES.includes(k)) {
      if (typeof v !== 'boolean') throw new Error(`${k} must be true or false.`);
      out[k] = v;
    } else if (k === 'scopeNotify') {
      out[k] = cleanScopeNotify(v);
    } else {
      throw new Error(`${k} is not a preference.`);
    }
  }
  return out;
}
