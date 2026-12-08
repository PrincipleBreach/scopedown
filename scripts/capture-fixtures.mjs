// Runs the extension's own in-page fetchers from Node against public programs and saves
// the raw responses as test fixtures. Usage: npm run fixtures [-- h1:<handle> bc:<code> ...]
// h1-hacktivity:<handle> saves a page of the program's disclosed reports, and
// h1-list:<handle>,<handle> the program-list rows of those programs, both signed out.
// Only public programs belong here. Private program data must never be committed.

import { writeFile, mkdir } from 'node:fs/promises';
import { DOMParser, parseHTML } from 'linkedom';
import * as hackerone from '../src/platforms/hackerone/program.js';
import * as bugcrowd from '../src/platforms/bugcrowd/program.js';
import { HACKTIVITY, PROGRAM_ROW } from '../src/platforms/hackerone/agent.js';

const DEFAULT = ['h1:security', 'h1:github', 'h1:shopify', 'h1:gitlab', 'bc:tesla', 'bc:okta', 'bc:zendesk', 'bc:openai-safety'];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT;
const realFetch = globalThis.fetch;
const out = new URL('../test/fixtures/', import.meta.url);
await mkdir(out, { recursive: true });

// The adapters' own GraphQL documents, sent without a session.
async function h1Graphql(query, variables) {
  const res = await realFetch('https://hackerone.com/graphql', {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0 ScopeDown-fixtures', 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors?.length) throw new Error(`HTTP ${res.status} ${JSON.stringify(body.errors || '')}`);
  return body.data;
}

for (const t of targets) {
  const [kind, id] = t.split(':');
  if (kind === 'h1-hacktivity' || kind === 'h1-list') {
    const dir = new URL(kind === 'h1-list' ? 'lists/' : 'hacktivity/', out);
    await mkdir(dir, { recursive: true });
    const data = kind === 'h1-list'
      ? await h1Graphql(`query ScopeDownFixtureList($handles: [String!], $n: Int!) { teams(first: $n, where: { handle: { _in: $handles } }) { nodes { ${PROGRAM_ROW} } } }`, { handles: id.split(','), n: id.split(',').length })
      : await h1Graphql(HACKTIVITY, { q: `disclosed:true AND team_handle:${id}`, from: 0, size: 10 });
    const file = kind === 'h1-list' ? 'hackerone-programs.json' : `hackerone-${id}.json`;
    await writeFile(new URL(file, dir), `${JSON.stringify(data, null, 1)}\n`);
    console.log(`${t}: saved ${file}`);
    continue;
  }
  const origin = kind === 'h1' ? 'https://hackerone.com' : 'https://bugcrowd.com';
  const page = kind === 'h1' ? `${origin}/${id}` : `${origin}/engagements/${id}`;

  // Pretend to be the program page: same globals the in-page function reads.
  const html = await (await realFetch(page, { headers: { 'User-Agent': 'Mozilla/5.0 ScopeDown-fixtures' } })).text();
  const { document } = parseHTML(html);
  globalThis.document = document;
  globalThis.DOMParser = DOMParser;
  globalThis.location = new URL(page);
  globalThis.fetch = (input, init = {}) => realFetch(new URL(input, origin), {
    ...init,
    headers: { 'User-Agent': 'Mozilla/5.0 ScopeDown-fixtures', ...init.headers },
  });

  const platform = kind === 'h1' ? hackerone : bugcrowd;
  const target = platform.match(new URL(page));
  const raw = await platform.fetchInPage(...platform.inPageArgs(target));
  globalThis.fetch = realFetch;
  if (raw.error) {
    console.error(`${t}: ${raw.error}`);
    process.exitCode = 1;
    continue;
  }
  const file = `${kind === 'h1' ? 'hackerone' : 'bugcrowd'}-${id}.json`;
  await writeFile(new URL(file, out), `${JSON.stringify(raw, null, 1)}\n`);
  console.log(`${t}: saved ${file}`);
}
