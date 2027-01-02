// Draws ScopeDown's icon PNGs from the SVGs in icons/: the frame of a viewfinder around the red
// wedge, on an ink tile. The toolbar sizes have their own drawings, on the pixel grid, so the
// frame stays sharp; the larger ones are the master drawing. The 128 is the Chrome Web Store's
// icon: 96 px of artwork with 16 px of transparent space around it.
// Usage: node scripts/icons.mjs   (needs rsvg-convert: brew install librsvg, apt install librsvg2-bin)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const icons = new URL('../icons/', import.meta.url).pathname;
const read = (f) => readFileSync(join(icons, f), 'utf8');
const inner = (svg) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

// The Chrome Web Store asks for 96 px of artwork inside a 128 px icon, the rest transparent.
const padded = (size, pad) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><svg x="${pad}" y="${pad}" width="${size - 2 * pad}" height="${size - 2 * pad}" viewBox="0 0 128 128">${inner(read('scopedown.svg'))}</svg></svg>`;

const OUT = {
  'icon-16.png': [read('scopedown-16.svg'), 16],
  'icon-32.png': [read('scopedown-32.svg'), 32],
  'icon-48.png': [padded(48, 6), 48],
  'icon-128.png': [padded(128, 16), 128],
};

const tmp = mkdtempSync(join(tmpdir(), 'scopedown-icons-'));
try {
  for (const [out, [svg, size]] of Object.entries(OUT)) {
    const src = join(tmp, 'icon.svg');
    writeFileSync(src, svg);
    execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), '-o', join(icons, out), src]);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`Drew ${Object.keys(OUT).length} icons.`);
