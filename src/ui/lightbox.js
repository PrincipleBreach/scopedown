// A large view of one image. A native modal <dialog> over a dark scrim; Escape, Close or a click
// outside the image closes it, and focus goes back to where it was.

import { h } from './dom.js';
import { icon } from './icons.js';

// Evidence previews are local: a data: image or a blob: URL, never a remote address.
const LOCAL = /^(data:image\/|blob:)/i;

export function openLightbox({ src, name }) {
  const opener = document.activeElement;
  const label = name || 'Image';
  const close = h('button', { class: 'btn btn--sm', type: 'button', onClick: () => el.close() }, icon('x', { size: 14 }), 'Close');
  const img = h('img', { class: 'lightbox-img', src: LOCAL.test(String(src)) ? src : null, alt: label, draggable: 'false' });
  const stage = h('div', { class: 'lightbox-stage' }, img);
  const el = h('dialog', { class: 'lightbox', 'aria-label': label },
    h('header', { class: 'lightbox-bar' }, h('span', { class: 'lightbox-name', text: name || '' }), close),
    stage,
  );
  // The dialog fills the viewport, so a click on it or on the empty stage is a click on the scrim.
  el.addEventListener('click', (e) => { if (e.target === el || e.target === stage) el.close(); });
  el.addEventListener('close', () => {
    el.remove();
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  });
  document.body.append(el);
  el.showModal();
  close.focus();
  return el;
}
