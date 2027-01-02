// Cover parts of a screenshot before it is attached. The image is drawn at its own resolution on
// a canvas that CSS scales to fit; regions are kept in image pixels, so the file that comes out is
// exact. Boxes are solid; pixelation averages coarse blocks.

import { h } from './dom.js';
import { icon } from './icons.js';

const KEEP = new Set(['image/png', 'image/jpeg', 'image/webp']);
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MIN = 2; // a drag shorter than this, in image pixels, is a click and draws nothing

// Resolves to a new File with the regions applied, the untouched file, or null when cancelled.
export async function redactImage(file) {
  const image = await decode(file);
  if (!image) return file;
  const { width: W, height: H } = image;
  const block = Math.max(8, Math.round(Math.min(W, H) * 0.02));

  const canvas = h('canvas', { class: 'redactor-canvas', width: W, height: H, 'aria-label': 'Image. Drag to cover a part of it.' });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const marquee = h('div', { class: 'redactor-marquee', hidden: true });
  const stage = h('div', { class: 'redactor-stage' }, canvas, marquee);
  const regions = [];
  let tool = 'box';

  const tools = [['box', 'Box'], ['pixelate', 'Pixelate']].map(([id, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === tool), dataset: { tool: id }, text, onClick: () => pick(id) }));
  const undo = h('button', { class: 'btn btn--plain btn--sm', type: 'button', disabled: true, 'aria-keyshortcuts': 'Control+Z Meta+Z', onClick: () => undoLast() }, 'Undo');
  const error = h('p', { class: 'redactor-error', role: 'alert', hidden: true, text: 'Could not save the covered image. Try again, or attach the original.' });
  const attach = h('button', { class: 'btn btn--primary', type: 'button', onClick: () => save() }, icon('check', { size: 14 }), 'Attach');

  const el = h('dialog', { class: 'dialog redactor', 'aria-labelledby': 'redactor-title' },
    h('div', { class: 'dialog-body' },
      h('div', { class: 'redactor-head' },
        h('h2', { id: 'redactor-title', text: 'Cover before attaching' }),
        h('span', { class: 'redactor-name muted', text: file.name }),
      ),
      h('div', { class: 'redactor-tools' },
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Tool' }, tools),
        undo,
      ),
      stage,
      h('p', { class: 'redactor-note muted', text: 'Boxes hide text for good. Pixelation can sometimes be reversed, so box anything secret.' }),
      error,
    ),
    h('footer', { class: 'dialog-footer' },
      h('button', { class: 'btn', type: 'button', onClick: () => finish(null) }, 'Cancel'),
      h('button', { class: 'btn', type: 'button', onClick: () => finish(file) }, 'Attach original'),
      attach,
    ),
  );

  function pick(id) {
    tool = id;
    for (const b of tools) b.setAttribute('aria-pressed', String(b.dataset.tool === id));
    marquee.dataset.tool = id;
  }

  function paint() {
    ctx.drawImage(image, 0, 0, W, H);
    for (const r of regions) apply(r);
    undo.disabled = !regions.length;
  }

  function apply({ tool: t, x, y, w, h: ht }) {
    if (t === 'box') {
      ctx.fillStyle = '#000';
      ctx.fillRect(x, y, w, ht);
      return;
    }
    const data = ctx.getImageData(x, y, w, ht);
    const px = data.data;
    for (let by = 0; by < ht; by += block) {
      for (let bx = 0; bx < w; bx += block) {
        const bw = Math.min(block, w - bx), bh = Math.min(block, ht - by);
        let r = 0, g = 0, b = 0, a = 0;
        for (let j = 0; j < bh; j++) {
          for (let i = (by + j) * w + bx, end = i + bw; i < end; i++) {
            const o = i * 4;
            r += px[o]; g += px[o + 1]; b += px[o + 2]; a += px[o + 3];
          }
        }
        const n = bw * bh;
        r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n); a = Math.round(a / n);
        for (let j = 0; j < bh; j++) {
          for (let i = (by + j) * w + bx, end = i + bw; i < end; i++) {
            const o = i * 4;
            px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
          }
        }
      }
    }
    ctx.putImageData(data, x, y);
  }

  function undoLast() {
    if (!regions.length) return;
    regions.pop();
    paint();
  }

  // ---- drawing: pointer events cover mouse, pen and touch alike.
  let start = null;
  const at = (e) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: Math.min(W, Math.max(0, Math.round((e.clientX - box.left) * W / box.width))),
      y: Math.min(H, Math.max(0, Math.round((e.clientY - box.top) * H / box.height))),
    };
  };
  const rect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

  function outline(r) {
    const c = canvas.getBoundingClientRect(), s = stage.getBoundingClientRect();
    const k = c.width / W;
    marquee.style.left = `${c.left - s.left - stage.clientLeft + r.x * k}px`;
    marquee.style.top = `${c.top - s.top - stage.clientTop + r.y * k}px`;
    marquee.style.width = `${r.w * k}px`;
    marquee.style.height = `${r.h * k}px`;
    marquee.hidden = false;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || start) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    start = { ...at(e), id: e.pointerId };
    outline(rect(start, start));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (start?.id === e.pointerId) outline(rect(start, at(e)));
  });
  canvas.addEventListener('pointerup', (e) => {
    if (start?.id !== e.pointerId) return;
    const r = rect(start, at(e));
    start = null;
    marquee.hidden = true;
    if (r.w < MIN || r.h < MIN) return;
    regions.push({ tool, ...r });
    apply(regions.at(-1));
    undo.disabled = false;
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (start?.id !== e.pointerId) return;
    start = null;
    marquee.hidden = true;
  });

  el.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoLast();
    }
  });

  let resolve;
  const result = new Promise((r) => { resolve = r; });
  let settled = false;
  function finish(value) {
    if (settled) return;
    settled = true;
    resolve(value);
    el.close();
  }
  // Escape, or any other way the dialog closes, is Cancel.
  el.addEventListener('close', () => {
    if (!settled) { settled = true; resolve(null); }
    el.remove();
  });

  async function save() {
    if (!regions.length) return finish(file);
    attach.setAttribute('aria-busy', 'true');
    error.hidden = true;
    const out = await encode(canvas, file);
    attach.removeAttribute('aria-busy');
    if (out) finish(out);
    else error.hidden = false;
  }

  pick(tool);
  paint();
  document.body.append(el);
  el.showModal();
  tools[0].focus();
  return result;
}

async function decode(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img.naturalWidth && img.naturalHeight ? img : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The original type when the browser can write it, otherwise PNG with the extension to match.
async function encode(canvas, file) {
  const want = KEEP.has(file.type) ? file.type : 'image/png';
  const blob = await new Promise((r) => canvas.toBlob(r, want, 0.92));
  if (!blob) return null;
  const type = blob.type || want;
  const name = type === file.type ? file.name : `${file.name.replace(/\.[^./\\]*$/, '') || 'image'}.${EXT[type] || 'png'}`;
  return new File([blob], name, { type, lastModified: Date.now() });
}
