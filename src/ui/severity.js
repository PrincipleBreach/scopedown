// How bad a finding is: a swatch and always its word, on Principle Breach's severity scale. Tone
// and not a rainbow, so it survives a black and white printer and leaves red with one meaning:
// Critical is solid red, High solid, Medium heavy lines, Low light lines, and none an outline.

const W = 24;
const H = 12;
const STEP = 3 / Math.cos(Math.PI / 6);
const SLOPE = Math.tan(Math.PI / 6);
const WEIGHT = { medium: 1.5, low: 0.6 };
const WORDS = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', none: 'None' };

// Lines 3 apart at 30 degrees, each cut where it meets the swatch's edge.
const LINES = Array.from({ length: Math.ceil((H + W * SLOPE) / STEP) }, (_, i) => {
  const start = (i + 0.5) * STEP;
  const from = Math.max(0, (start - H) / SLOPE);
  const to = Math.min(W, start / SLOPE);
  const at = (x) => `${x.toFixed(2)} ${(start - x * SLOPE).toFixed(2)}`;
  return to > from ? `M${at(from)}L${at(to)}` : '';
}).join('');

export function severity(level) {
  const ns = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const key = WORDS[level] ? level : 'none';
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true', focusable: 'false' });
  if (key === 'critical') svg.append(el('rect', { class: 'sev-critical', width: W, height: H, rx: 2.4 }));
  else if (key === 'high') svg.append(el('rect', { width: W, height: H, rx: 2.4, fill: 'currentColor' }));
  else {
    if (WEIGHT[key]) svg.append(el('path', { d: LINES, fill: 'none', stroke: 'currentColor', 'stroke-width': WEIGHT[key] }));
    svg.append(el('rect', { x: 0.6, y: 0.6, width: W - 1.2, height: H - 1.2, rx: 1.8, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 }));
  }
  const span = document.createElement('span');
  span.className = 'sev';
  span.dataset.level = key;
  span.append(svg, WORDS[key]);
  return span;
}
