// Shared UI bits: slide-up panel ("sheet"), busy overlay.
import { $ } from './util.js';
import { hydrateIcons } from './icons.js';

let onCloseCb = null;
let pushed = false;

export function openSheet(title, content, { onClose } = {}) {
  const body = $('#sheet-body');
  $('#sheet-title').textContent = title;
  body.innerHTML = '';
  if (typeof content === 'string') body.innerHTML = content; else body.appendChild(content);
  hydrateIcons(body);
  body.scrollTop = 0;
  const wasOpen = isSheetOpen();
  $('#sheet').classList.remove('hidden');
  $('#sheet-backdrop').classList.remove('hidden');
  if (!wasOpen) {
    // so the phone's back button closes the panel instead of leaving the app
    history.pushState({ sheet: true }, '');
    pushed = true;
  } else {
    onCloseCb?.();
  }
  onCloseCb = onClose || null;
  return body;
}

export function closeSheet(fromHistory = false) {
  if (!isSheetOpen()) return;
  $('#sheet').classList.add('hidden');
  $('#sheet-backdrop').classList.add('hidden');
  const cb = onCloseCb; onCloseCb = null;
  cb?.();
  if (pushed && !fromHistory) { pushed = false; window.__ignorePop = true; history.back(); }
  pushed = false;
}

// Close the panel and wait until the browser has finished going "back", then run fn
// (needed before changing pages, otherwise the history step would undo it).
export function closeSheetThen(fn) {
  if (!isSheetOpen()) return fn();
  const willPop = pushed;
  closeSheet();
  if (!willPop) return fn();
  let done = false;
  const go = () => { if (done) return; done = true; window.removeEventListener('popstate', go); setTimeout(fn, 0); };
  window.addEventListener('popstate', go);
  setTimeout(go, 400);
}

export const isSheetOpen =() => !$('#sheet').classList.contains('hidden');

export function busy(text) {
  if (text === false) { $('#busy').classList.add('hidden'); return; }
  $('#busy-text').textContent = text || '';
  $('#busy').classList.remove('hidden');
}

export function initSheet() {
  $('#sheet-close').addEventListener('click', () => closeSheet());
  $('#sheet-backdrop').addEventListener('click', () => closeSheet());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isSheetOpen()) closeSheet(); });
}

// Simple segmented control helper: <div class="seg" data-key="x"><button data-v="a">...
export function bindSeg(root, current, onPick) {
  root.querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === String(current));
    b.addEventListener('click', () => {
      root.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      onPick(b.dataset.v);
    });
  });
}
