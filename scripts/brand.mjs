// Copies the little ScopeDown takes from Principle Breach, its maker: the logo that signs the
// console, and the banner at the top of the README. ScopeDown's own look is its own; nothing else
// comes from the company's design system. The files are copied from the private repo
// principle-breach-branding, never redrawn. Set BRAND to it, or keep it where the Principle Breach
// folder puts it (web/principle-breach-branding, beside oss/).
// Usage: node scripts/brand.mjs [--check]

import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const brand = process.env.BRAND || join(root, '../../web/principle-breach-branding');
const check = process.argv.includes('--check');

if (!existsSync(join(brand, 'core/logo'))) {
  console.error(`No brand repo at ${brand}. Clone PrincipleBreach/principle-breach-branding and set BRAND to it.`);
  process.exit(1);
}

// Brand file -> file here, byte for byte.
const COPIES = {
  'core/logo/svg/lockup-small-ink.svg': 'icons/brand/lockup-small-ink.svg',
  'core/logo/svg/lockup-small-white.svg': 'icons/brand/lockup-small-white.svg',
  'social/links/github-readme-paper.png': '.github/readme-paper.png',
  'social/links/github-readme-black.png': '.github/readme-black.png',
};

if (check) {
  const stale = Object.entries(COPIES).filter(([from, to]) => {
    const here = join(root, to);
    return !existsSync(here) || !readFileSync(here).equals(readFileSync(join(brand, from)));
  });
  for (const [from, to] of stale) console.error(`${to} differs from the brand's ${from}.`);
  if (stale.length) {
    console.error('Run npm run brand to copy them again.');
    process.exit(1);
  }
  console.log('The Principle Breach files match principle-breach-branding.');
  process.exit(0);
}

for (const [from, to] of Object.entries(COPIES)) {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  copyFileSync(join(brand, from), join(root, to));
}
console.log(`Copied ${Object.keys(COPIES).length} Principle Breach files.`);
