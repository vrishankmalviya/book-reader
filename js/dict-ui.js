// Meaning layers: see-through cards that float just above the word.
//
// Rules:
//  • Select text in the book and tap "Meaning": layer 1 appears above it.
//    Several words: the meaning of the whole phrase (idioms etc.), otherwise each word's meaning in order.
//  • Tap any word inside a meaning → that word's meaning opens as a new layer above it.
//  • Tap anywhere else on a meaning → only the layers opened from it ("meaning of meaning") close.
//  • Tap the highlighted word inside a meaning again → same: closes the layers above it.
//  • Tap the page (or ×, or turn the page) → all layers close.
import { esc } from './util.js';
import { icon } from './icons.js';
import { lookup, cleanTerm } from './dictionary.js';
import { speaker } from './tts.js';

const stack = []; // [{el, term}]
let host = null;
let onAllClosed = null;
let seq = 0;

function ensureHost() {
  if (host) return host;
  host = document.createElement('div');
  host.id = 'dict-layers';
  document.body.appendChild(host);
  host.addEventListener('click', onClick);
  window.addEventListener('resize', () => closeAll());
  return host;
}

export const isOpen = () => stack.length > 0;

// Wrap every word in a tappable span.
function words(text) {
  const parts = String(text || '').split(/([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’\-]*)/u);
  return parts.map((p, i) => (i % 2 ? `<span class="dw">${esc(p)}</span>` : esc(p))).join('');
}

function render(result, term) {
  const head = (t, extra = '') => `<div class="dl-head"><span class="dl-term">${esc(t)}</span>${extra}
      <button class="dl-btn" data-act="speak" aria-label="Pronounce">${icon('headphones')}</button>
      <button class="dl-btn" data-act="close" aria-label="Close">${icon('close')}</button></div>`;
  if (result === 'loading') return head(term) + `<div class="dl-body"><div class="dl-loading"><span></span><span></span><span></span></div></div>`;
  const nWords = term.split(/\s+/).filter(Boolean).length;
  if (result.offline) return head(term) + `<div class="dl-body dl-msg">You're offline. Meanings need internet the first time (words you looked up before work offline).${nWords > 1 ? `<p>${words(term)}</p>` : ''}</div>`;
  if (result.error) return head(term) + `<div class="dl-body dl-msg">Couldn't reach the dictionary. Try again in a moment.</div>`;
  if (result.phrase) {
    const short = (r) => {
      const m = r?.meanings?.[0];
      if (m) return `${m.pos ? `<i class="dl-wpos">${esc(m.pos)}</i> ` : ''}${words(m.defs[0]?.d || '')}`;
      return `<span class="dl-none">${r?.offline ? 'offline' : r?.error ? "couldn't load" : 'no meaning found'}</span>`;
    };
    return head(term) + `<div class="dl-body"><div class="dl-hint">No dictionary entry for the whole phrase, so here is each word's meaning. Tap any word for more.</div>
      <ul class="dl-wbw">${result.words.map(x => `<li><span class="dw dl-word">${esc(x.word)}</span> ${short(x.result)}</li>`).join('')}</ul>
      ${result.more ? `<div class="dl-hint">…and ${result.more} more word${result.more === 1 ? '' : 's'}. Select fewer words to see them.</div>` : ''}</div>`;
  }
  if (result.notFound) {
    return head(term) + `<div class="dl-body dl-msg">${nWords > 1
      ? `No meaning found for the whole phrase. Tap a word to see its meaning:<p class="dl-words">${words(term)}</p>`
      : 'No meaning found for this word.'}</div>`;
  }
  const extra = result.phonetic ? `<span class="dl-phon">${esc(result.phonetic)}</span>` : '';
  const body = result.meanings.slice(0, 4).map(m => `
    <div class="dl-pos">${esc(m.pos || '')}</div>
    <ol>${m.defs.slice(0, 3).map(d => `<li>${words(d.d)}${d.ex ? `<div class="dl-ex">“${words(d.ex)}”</div>` : ''}</li>`).join('')}</ol>
    ${m.syn?.length ? `<div class="dl-syn">Similar: ${m.syn.slice(0, 6).map(s => words(s)).join(', ')}</div>` : ''}`).join('');
  return head(result.term || term, extra) + `<div class="dl-body">${body}<div class="dl-src">${esc(result.source || '')}</div></div>`;
}

// Place the card above the rect (viewport coordinates); below it if there's no room.
function place(el, rect) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = Math.min(360, vw - 16);
  el.style.width = w + 'px';
  const cx = (rect.left + rect.right) / 2;
  const left = Math.max(8, Math.min(vw - w - 8, cx - w / 2));
  el.style.left = left + 'px';
  el.style.setProperty('--arrow-x', Math.max(16, Math.min(w - 16, cx - left)) + 'px');
  const above = rect.top - 10;
  const below = vh - rect.bottom - 10;
  el.style.top = el.style.bottom = '';
  if (above >= 150 || above >= below) {
    el.classList.remove('below');
    el.style.bottom = (vh - rect.top + 10) + 'px';
    el.style.maxHeight = Math.max(110, Math.min(above - 8, vh * 0.55)) + 'px';
  } else {
    el.classList.add('below');
    el.style.top = (rect.bottom + 10) + 'px';
    el.style.maxHeight = Math.max(110, Math.min(below - 8, vh * 0.55)) + 'px';
  }
}

// level 0 = meaning of the word in the book; 1 = meaning of a word inside it; …
export async function openLayer(text, rect, level = 0) {
  ensureHost();
  const term = cleanTerm(text);
  if (!term) return;
  closeFrom(level, true);
  const el = document.createElement('div');
  el.className = 'dict-layer';
  el.dataset.level = level;
  el.style.zIndex = 10 + level;
  el.innerHTML = render('loading', term);
  host.appendChild(el);
  place(el, rect);
  const entry = { el, term, rect, id: ++seq };
  stack[level] = entry;
  const result = await lookup(term);
  if (stack[level] !== entry) return; // closed or replaced meanwhile
  el.innerHTML = render(result, term);
  place(el, rect);
}

// Update the first layer while the finger slides over more words.
export function updateFirst(text, rect) {
  if (!stack[0] || cleanTerm(text) === stack[0].term) return;
  openLayer(text, rect, 0);
}

function closeFrom(level, keepActive = false) {
  while (stack.length > level) {
    const e = stack.pop();
    e?.el.remove();
  }
  if (level > 0 && !keepActive) stack[level - 1]?.el.querySelectorAll('.dw.active').forEach(w => w.classList.remove('active'));
}

export function closeAll() {
  const had = stack.length > 0;
  closeFrom(0);
  if (had) onAllClosed?.();
}

export function onClosed(fn) { onAllClosed = fn; }

function onClick(e) {
  const layer = e.target.closest('.dict-layer');
  if (!layer) return;
  e.stopPropagation();
  const level = +layer.dataset.level;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') { level === 0 ? closeAll() : closeFrom(level); return; }
  if (act === 'speak') { speakWord(stack[level]?.term); return; }
  const w = e.target.closest('.dw');
  if (w && !w.classList.contains('active')) {
    closeFrom(level + 1);
    layer.querySelectorAll('.dw.active').forEach(x => x.classList.remove('active'));
    w.classList.add('active');
    openLayer(w.textContent, w.getBoundingClientRect(), level + 1);
    return;
  }
  // tapped the meaning itself (or the already-open word): close only what was opened from it
  closeFrom(level + 1);
}

function speakWord(t) {
  if (!t || !('speechSynthesis' in window)) return;
  if (speaker.state === 'playing') speaker.pause();
  const u = new SpeechSynthesisUtterance(t);
  const v = speaker.voice;
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = 0.9;
  speechSynthesis.speak(u);
}
