// The page a first install opens: three steps, the real shortcut, the platforms ScopeDown reads.

import { ADAPTERS } from './platforms/index.js';

const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const kbd = (text) => Object.assign(document.createElement('kbd'), { textContent: text });

// The keys that open the popup, as the browser has them ("Alt+Shift+S", or "⌥⇧S" on a Mac).
ext.commands?.getAll().then((all) => {
  const keys = all.find((c) => c.name === '_execute_action')?.shortcut;
  if (!keys) return;
  const caps = keys.includes('+') ? keys.split('+') : [...keys];
  $('copy-how').replaceChildren('Open a program page and press ', ...caps.flatMap((k, i) => (i ? [' ', kbd(k)] : [kbd(k)])), ' (or click ScopeDown), then ', kbd('↵'), ' to copy it as Markdown.');
}, () => {});

$('platforms').replaceChildren('Works on ', ...ADAPTERS.flatMap((a, i) => [
  i ? (i === ADAPTERS.length - 1 ? ' and ' : ', ') : '',
  Object.assign(document.createElement('a'), { className: 'inline-link', href: a.origin, target: '_blank', rel: 'noopener', textContent: a.label }),
]), ' programs, public or private, with the access your account has.');
