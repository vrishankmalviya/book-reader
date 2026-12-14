// Reader screen: connects the toolbar, panels and read-aloud to the EPUB/PDF engine.
import { $, $$, esc, toast, debounce, download } from './util.js';
import { icon } from './icons.js';
import { EpubEngine } from './engine-epub.js';
import { PdfEngine } from './engine-pdf.js';
import { getBook, updateBook, getFile, getSettings, setSettings, listAnnotations, addAnnotation, updateAnnotation, removeAnnotation, addReadingTime } from './store.js';
import { openSheet, closeSheet, closeSheetThen, bindSeg, busy } from './ui.js';
import { speaker } from './tts.js';
import { drive } from './drive.js';
import { importFile } from './importer.js';
import { downloadServerBook } from './server-books.js';
import { applyAppTheme } from './theme.js';
import * as dict from './dict-ui.js';

let engine = null;
let book = null;
let settings = null;
let state = { position: null, progress: 0, chapter: '' };
let selection = null;
let bookmarks = [];
let readTimer = null;
let lastActivity = Date.now();
let wakeLock = null;
let sliderDragging = false;
let lastLookupTap = 0;

const savePosition = debounce(async () => {
  if (!book || !state.position) return;
  const patch = { position: state.position, lastOpened: Date.now() };
  if (state.progress != null) {
    patch.progress = state.progress;
    if (state.progress >= 0.995 && book.status !== 'finished') patch.status = 'finished';
    else if (book.status === 'unread') patch.status = 'reading';
  }
  book = await updateBook(book.id, patch, { silent: true }) || book;
}, 800);

// ---------------------------------------------------------------- open / close
export async function openReader(id, { downloadOnly = false } = {}) {
  let rec = await getBook(id);
  if (!rec) { toast('Book not found'); location.hash = '#/'; return false; }

  if (!rec.hasLocal && rec.serverPath && (!rec.driveId || !drive.hasValidToken)) {
    // a book from the website's books/ folder
    try {
      busy('Downloading book…');
      const blob = await downloadServerBook(rec, p => busy(`Downloading book… ${Math.round(p * 100)}%`));
      busy('Preparing book…');
      await importFile(new File([blob], rec.fileName, { type: rec.type === 'pdf' ? 'application/pdf' : 'application/epub+zip' }), { id: rec.id });
      rec = await getBook(id);
    } catch (e) {
      busy(false);
      toast(navigator.onLine ? (e.message || 'Download failed') : 'You are offline. Open this book once while online to keep it on this device.', 4000);
      location.hash = '#/';
      return false;
    }
    busy(false);
    if (downloadOnly) { toast('Downloaded'); location.hash = '#/'; return false; }
  }

  if (!rec.hasLocal) {
    if (!rec.driveId) { toast('This book is not on this device yet. Sync with Google Drive first.'); location.hash = '#/'; return false; }
    try {
      if (!drive.hasValidToken) await drive.signIn();
      busy('Downloading from Google Drive…');
      const blob = await drive.download(rec.driveId, p => busy(`Downloading from Google Drive… ${Math.round(p * 100)}%`));
      busy('Preparing book…');
      await importFile(new File([blob], rec.fileName || `${rec.title}.${rec.type}`, { type: blob.type }), { driveId: rec.driveId });
      rec = await getBook(id);
    } catch (e) {
      busy(false);
      toast(e.message || 'Download failed');
      location.hash = '#/';
      return false;
    }
    busy(false);
    if (downloadOnly) { toast('Downloaded'); location.hash = '#/'; return false; }
  }

  const blob = await getFile(id);
  if (!blob) { toast('Book file missing'); return false; }
  book = rec;
  settings = await getSettings();

  $('#library').classList.add('hidden');
  const r = $('#reader');
  r.classList.remove('hidden', 'immersive');
  r.dataset.type = book.type;
  $('#r-title').textContent = book.title;
  $('#r-chapter').textContent = book.author || '';
  $('#r-pageinfo').textContent = '';
  $('#pdf-zoom').classList.toggle('hidden', book.type !== 'pdf');
  $('#loading-book').classList.remove('hidden');
  applyLayoutVars();

  const Engine = book.type === 'pdf' ? PdfEngine : EpubEngine;
  engine = new Engine($('#viewer'), book, blob, {
    onRelocate, onTap, onKey, onSelect, onLookup,
    onZoom: (z) => updateBook(book.id, { pdfZoom: z }, { silent: true }),
    onLookupTap: () => { lastLookupTap = Date.now(); dict.closeAll(); },
    onAnnotationClick: (annId) => setTimeout(() => { if (Date.now() - lastLookupTap > 500) editAnnotation(annId); }, 350),
  });
  try {
    await engine.open(settings);
  } catch (e) {
    console.error(e);
    $('#loading-book').classList.add('hidden');
    toast('Could not open this book: ' + (e.message || e));
    closeReader();
    return false;
  }
  $('#loading-book').classList.add('hidden');
  await refreshAnnotations();
  await updateBook(book.id, { lastOpened: Date.now(), status: book.status === 'unread' ? 'reading' : book.status }, { silent: true });
  startReadingClock();
  if (settings.keepAwake) requestWakeLock();
  return true;
}

export function closeReader() {
  dict.closeAll();
  if (speaker.state !== 'stopped') speaker.stop();
  hideTtsBar();
  hideSelBar();
  savePosition();
  stopReadingClock();
  releaseWakeLock();
  try { engine?.destroy(); } catch {}
  engine = null; book = null;
  $('#reader').classList.add('hidden');
  $('#library').classList.remove('hidden');
}

export const readerOpen = () => !!engine;
window.__reader = () => ({ engine, book, state }); // handy for debugging in the browser console

function applyLayoutVars() {
  const side = { small: '10px', medium: '22px', large: '46px' }[settings.margin] || '22px';
  $('#reader').style.setProperty('--side', side);
}

// ---------------------------------------------------------------- engine callbacks
function onRelocate(info) {
  if (dict.isOpen() && JSON.stringify(info.position) !== JSON.stringify(state.position)) dict.closeAll();
  state = { ...state, ...info };
  if (info.chapter) $('#r-chapter').textContent = info.chapter;
  $('#r-pageinfo').textContent = info.pageInfo || '';
  const slider = $('#r-progress');
  slider.disabled = info.progress == null;
  if (!sliderDragging && info.progress != null) slider.value = Math.round(info.progress * 1000);
  updateBookmarkIcon();
  savePosition();
  lastActivity = Date.now();
}

function onTap(zone) {
  if (!$('#sel-bar').classList.contains('hidden')) { hideSelBar(); return; }
  if (zone === 'left') engine.prev();
  else if (zone === 'right') engine.next();
  else $('#reader').classList.toggle('immersive');
  lastActivity = Date.now();
}

function onKey(e) {
  if (!engine || e.target?.matches?.('input, textarea, select')) return;
  if (e.key === 'Escape' && dict.isOpen()) { dict.closeAll(); return; }
  if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey && book.type === 'epub')) { e.preventDefault?.(); engine.next(); }
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault?.(); engine.prev(); }
  else if (e.key === 'b' && !e.ctrlKey && !e.metaKey) toggleBookmark();
  lastActivity = Date.now();
}

function onSelect(sel) {
  selection = sel;
  $('#sel-bar').classList.remove('hidden');
  $('#reader').classList.remove('immersive');
}
// Hold on a word (or slide over several words) → meaning layer + highlight bar
let extendTimer = null;
function onLookup(info) {
  selection = { text: info.text, anchor: info.anchor, label: info.label, clear: info.clear, rect: info.rect };
  $('#sel-bar').classList.remove('hidden');
  clearTimeout(extendTimer);
  if (info.phase === 'start') dict.openLayer(info.text, info.rect, 0);
  else if (info.phase === 'extend') extendTimer = setTimeout(() => dict.updateFirst(info.text, info.rect), 300);
  else dict.updateFirst(info.text, info.rect);
}
dict.onClosed(() => { engine?.clearLookup?.(); hideSelBar(); });

function hideSelBar() {
  $('#sel-bar').classList.add('hidden');
  selection = null;
}

// ---------------------------------------------------------------- annotations
async function refreshAnnotations() {
  const all = await listAnnotations(book.id);
  bookmarks = all.filter(a => a.kind === 'bookmark');
  engine.renderAnnotations(all);
  updateBookmarkIcon();
  return all;
}

function updateBookmarkIcon() {
  if (!engine) return;
  const on = !!engine.bookmarkOnPage(bookmarks);
  const btn = $('#r-bookmark');
  btn.innerHTML = icon(on ? 'bookmarkFill' : 'bookmark');
  btn.classList.toggle('on', on);
}

async function toggleBookmark() {
  const existing = engine.bookmarkOnPage(bookmarks);
  if (existing) {
    await removeAnnotation(existing.id);
    toast('Bookmark removed');
  } else {
    const t = await engine.bookmarkTarget();
    await addAnnotation({ bookId: book.id, kind: 'bookmark', ...t, label: state.chapter || t.label, progress: state.progress });
    toast('Page bookmarked');
  }
  await refreshAnnotations();
}

async function highlight(color, withNote = false) {
  if (!selection) return;
  const sel = selection;
  sel.clear?.();
  const a = await addAnnotation({ bookId: book.id, kind: 'highlight', ...sel.anchor, text: sel.text, color, note: '', label: state.chapter || sel.label, progress: state.progress });
  engine.addAnnotation(a);
  hideSelBar();
  if (withNote) editAnnotation(a.id, true);
}

async function editAnnotation(id, focusNote = false) {
  const all = await listAnnotations(book.id);
  const a = all.find(x => x.id === id);
  if (!a) return;
  const body = openSheet(a.kind === 'bookmark' ? 'Bookmark' : 'Highlight', `
    <ul class="list"><li><div class="row"><div class="grow quote" style="--hl:${hlColor(a.color)}">${esc(a.text)}</div></div></li></ul>
    ${a.kind === 'highlight' ? `<div class="field"><span class="lbl">Colour</span>
      <div style="display:flex;gap:6px">${['yellow', 'green', 'blue', 'pink'].map(c => `<button class="swatch" data-color="${c}" style="${c === a.color ? 'outline:3px solid var(--accent);outline-offset:2px' : ''}"></button>`).join('')}</div></div>` : ''}
    <div class="field"><label for="an-note">Note</label><textarea id="an-note" placeholder="Write your thoughts…">${esc(a.note || '')}</textarea></div>
    <div class="btn-row">
      <button class="btn primary" id="an-save">Save</button>
      <button class="btn" id="an-go">Go to</button>
      ${a.kind === 'highlight' ? `<button class="btn" id="an-listen">${icon('headphones')} Listen from here</button>` : ''}
      <button class="btn danger" id="an-del">${icon('trash')} Delete</button>
    </div>`);
  let color = a.color;
  body.querySelectorAll('.swatch').forEach(s => s.addEventListener('click', () => {
    color = s.dataset.color;
    body.querySelectorAll('.swatch').forEach(x => x.style.outline = x === s ? '3px solid var(--accent)' : '');
    body.querySelectorAll('.swatch').forEach(x => x.style.outlineOffset = '2px');
  }));
  if (focusNote) setTimeout(() => $('#an-note')?.focus(), 250);
  $('#an-save').onclick = async () => {
    const upd = await updateAnnotation(id, { note: $('#an-note').value.trim(), color });
    if (upd.kind === 'highlight') engine.addAnnotation(upd);
    closeSheet(); toast('Saved');
  };
  $('#an-go').onclick = () => { closeSheet(); engine.goTo(targetOf(a)); };
  $('#an-del').onclick = async () => {
    await removeAnnotation(id);
    engine.removeAnnotation(a, true);
    await refreshAnnotations();
    closeSheet(); toast('Deleted');
  };
  const l = $('#an-listen');
  if (l) l.onclick = () => { closeSheet(); startTts(a.cfi || { page: a.page, text: a.text }); };
}

const hlColor = (c) => ({ yellow: '#ffd84d', green: '#7fd98a', blue: '#7db8ff', pink: '#ff8fc0' }[c] || '#ffd84d');
const targetOf = (a) => a.cfi ? { cfi: a.cfi } : { page: a.page };

// ---------------------------------------------------------------- panels
async function showToc() {
  const toc = await engine.getToc();
  if (!toc.length) { openSheet('Contents', `<p class="hint">This book has no table of contents.</p>`); return; }
  const render = (items, depth = 0) => items.map((it, i) => `
    <li><button data-t='${esc(JSON.stringify(it.target || null))}' class="${depth ? 'sub' : ''} ${it.label === state.chapter ? 'current' : ''}" style="padding-left:${4 + depth * 16}px">
      <span class="grow">${esc(it.label)}</span>${it.page ? `<span class="meta">${it.page}</span>` : ''}</button></li>
    ${it.children?.length ? render(it.children, depth + 1) : ''}`).join('');
  const body = openSheet('Contents', `<ul class="list">${render(toc)}</ul>`);
  body.querySelector('.current')?.scrollIntoView({ block: 'center' });
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    const t = JSON.parse(b.dataset.t);
    if (!t) return;
    closeSheet();
    engine.goTo(t);
  });
}

async function showNotes(tab = 'highlight') {
  const all = await listAnnotations(book.id);
  const order = (a, b) => (a.progress ?? 0) - (b.progress ?? 0) || (a.page || 0) - (b.page || 0) || a.createdAt - b.createdAt;
  const hl = all.filter(a => a.kind === 'highlight').sort(order);
  const bm = all.filter(a => a.kind === 'bookmark').sort(order);
  const list = tab === 'highlight' ? hl : bm;
  const body = openSheet('Bookmarks & notes', `
    <div class="tabs"><button data-tab="highlight" class="${tab === 'highlight' ? 'on' : ''}">Highlights (${hl.length})</button>
    <button data-tab="bookmark" class="${tab === 'bookmark' ? 'on' : ''}">Bookmarks (${bm.length})</button></div>
    ${list.length ? `<ul class="list">${list.map(a => `
      <li><div class="row">
        <button class="grow" data-go="${a.id}" style="all:unset;cursor:pointer;flex:1;min-width:0">
          <div class="meta">${esc(a.label || '')}${a.progress != null ? ` · ${Math.round(a.progress * 100)}%` : ''}</div>
          <div class="quote" style="--hl:${a.kind === 'bookmark' ? 'var(--accent)' : hlColor(a.color)}">${esc(a.text || '(bookmark)')}</div>
          ${a.note ? `<div class="note-text">${esc(a.note)}</div>` : ''}
        </button>
        <button class="icon" data-edit="${a.id}" aria-label="Edit">${icon('edit')}</button>
      </div></li>`).join('')}</ul>`
      : `<p class="hint">${tab === 'highlight' ? 'Select text in the book to highlight it or add a note.' : 'Tap the bookmark icon at the top to bookmark a page.'}</p>`}
    ${hl.length ? `<div class="btn-row"><button class="btn" id="exp-md">${icon('download')} Export notes (Markdown)</button></div>` : ''}`);
  body.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) return showNotes(t.dataset.tab);
    const go = e.target.closest('[data-go]');
    if (go) { const a = all.find(x => x.id === go.dataset.go); closeSheet(); engine.goTo(targetOf(a)); return; }
    const ed = e.target.closest('[data-edit]');
    if (ed) editAnnotation(ed.dataset.edit);
  });
  $('#exp-md')?.addEventListener('click', () => download(`${book.title} - notes.md`, notesMarkdown(book, hl), 'text/markdown'));
}

export function notesMarkdown(b, hl) {
  let md = `# ${b.title}\n${b.author ? `*${b.author}*\n` : ''}\n`;
  let lastLabel = null;
  for (const a of hl) {
    if (a.label && a.label !== lastLabel) { md += `\n## ${a.label}\n\n`; lastLabel = a.label; }
    md += `> ${a.text.replace(/\n+/g, ' ')}\n\n`;
    if (a.note) md += `${a.note}\n\n`;
  }
  return md;
}

function showSearch() {
  const body = openSheet('Search in book', `
    <form class="search-row" id="s-form"><input type="search" id="s-q" placeholder="Word or phrase" autocomplete="off" enterkeyhint="search">
    <button class="btn primary">${icon('search')}</button></form>
    <div id="s-status" class="hint"></div><ul class="list" id="s-results"></ul>`);
  setTimeout(() => $('#s-q').focus(), 200);
  let run = 0;
  $('#s-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#s-q').value.trim();
    if (!q) return;
    const my = ++run;
    $('#s-status').textContent = 'Searching…';
    $('#s-results').innerHTML = '';
    const results = await engine.search(q, (p) => { if (my === run) $('#s-status').textContent = `Searching… ${Math.round(p * 100)}%`; });
    if (my !== run) return;
    $('#s-status').textContent = results.length ? `${results.length}${results.length >= 300 ? '+' : ''} results` : 'No results';
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    $('#s-results').innerHTML = results.map((r, i) => `<li><button data-i="${i}"><div class="grow"><div class="meta">${esc(r.label || '')}</div>
      <div>${esc(r.excerpt).replace(re, m => `<mark>${m}</mark>`)}</div></div></button></li>`).join('');
    $('#s-results').onclick = (ev) => {
      const b = ev.target.closest('[data-i]');
      if (!b) return;
      closeSheet();
      engine.goTo(results[+b.dataset.i].target);
    };
  });
}

export function displaySettingsHtml(s, type) {
  const fonts = [
    ['publisher', 'Book default'], ['Georgia, serif', 'Georgia (serif)'], ['"Palatino Linotype", Palatino, "Book Antiqua", serif', 'Palatino'],
    ['"Times New Roman", Times, serif', 'Times'], ['system-ui, -apple-system, Roboto, sans-serif', 'Sans-serif'],
    ['Verdana, Geneva, sans-serif', 'Verdana (wide)'], ['"Noto Sans Devanagari", "Mangal", "Nirmala UI", sans-serif', 'Hindi / Devanagari'],
    ['ui-monospace, Menlo, Consolas, monospace', 'Monospace'],
  ];
  const themes = [['light', '#fff', '#222'], ['sepia', '#f4ecd8', '#3b2f22'], ['dark', '#1c1b21', '#ddd'], ['black', '#000', '#ccc']];
  return `
    <div class="field"><span class="lbl">Theme</span><div class="theme-dots" id="ds-theme">
      ${themes.map(([k, bg, fg]) => `<button data-v="${k}" title="${k}" style="background:${bg};color:${fg}" class="${s.theme === k ? 'on' : ''}">Aa</button>`).join('')}</div></div>
    ${type !== 'pdf' ? `
    <div class="field"><span class="lbl">Text size</span><div class="stepper" data-k="fontSize" data-step="10" data-min="60" data-max="250" data-unit="%">
      <button>−</button><output>${s.fontSize}%</output><button>+</button></div></div>
    <div class="field"><label for="ds-font">Font</label><select id="ds-font">${fonts.map(([v, l]) => `<option value='${v}' ${s.fontFamily === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><span class="lbl">Line spacing</span><div class="stepper" data-k="lineHeight" data-step="0.1" data-min="1" data-max="2.6" data-unit="">
      <button>−</button><output>${s.lineHeight.toFixed(1)}</output><button>+</button></div></div>
    <div class="field"><span class="lbl">Margins</span><div class="seg" id="ds-margin"><button data-v="small">Small</button><button data-v="medium">Medium</button><button data-v="large">Large</button></div></div>
    <div class="field"><span class="lbl">Layout</span><div class="seg" id="ds-flow"><button data-v="paginated">Pages</button><button data-v="scrolled">Scroll</button></div></div>
    <label class="check"><input type="checkbox" id="ds-justify" ${s.justify ? 'checked' : ''}> Justify text</label>` : `
    <div class="field"><span class="lbl">PDF page fit</span><div class="seg" id="ds-fit"><button data-v="width">Fit width</button><button data-v="page">Whole page</button></div></div>
    <p class="hint">Pinch with two fingers or use the zoom buttons at the bottom to zoom. Dark themes invert PDF colours for night reading.</p>`}
    <label class="check"><input type="checkbox" id="ds-hold" ${s.holdLookup !== false ? 'checked' : ''}> Hold a word to see its meaning</label>
    <label class="check"><input type="checkbox" id="ds-awake" ${s.keepAwake ? 'checked' : ''}> Keep screen on while reading</label>`;
}

export function bindDisplaySettings(body, onChange) {
  const set = async (patch) => { const s = await setSettings(patch); onChange?.(s, patch); };
  body.querySelectorAll('#ds-theme button').forEach(b => b.addEventListener('click', () => {
    body.querySelectorAll('#ds-theme button').forEach(x => x.classList.toggle('on', x === b));
    set({ theme: b.dataset.v });
  }));
  body.querySelectorAll('.stepper').forEach(st => {
    const [minus, plus] = st.querySelectorAll('button');
    const out = st.querySelector('output');
    const step = +st.dataset.step, min = +st.dataset.min, max = +st.dataset.max, k = st.dataset.k;
    const change = async (d) => {
      const s = await getSettings();
      const v = Math.round(Math.min(max, Math.max(min, s[k] + d * step)) * 10) / 10;
      out.textContent = k === 'lineHeight' ? v.toFixed(1) : v + st.dataset.unit;
      set({ [k]: v });
    };
    minus.onclick = () => change(-1);
    plus.onclick = () => change(1);
  });
  getSettings().then(s => {
    const m = body.querySelector('#ds-margin'); if (m) bindSeg(m, s.margin, v => set({ margin: v }));
    const f = body.querySelector('#ds-flow'); if (f) bindSeg(f, s.flow, v => set({ flow: v }));
    const p = body.querySelector('#ds-fit'); if (p) bindSeg(p, s.pdfFit, v => set({ pdfFit: v }));
  });
  body.querySelector('#ds-font')?.addEventListener('change', (e) => set({ fontFamily: e.target.value }));
  body.querySelector('#ds-justify')?.addEventListener('change', (e) => set({ justify: e.target.checked }));
  body.querySelector('#ds-hold')?.addEventListener('change', (e) => set({ holdLookup: e.target.checked }));
  body.querySelector('#ds-awake')?.addEventListener('change', (e) => set({ keepAwake: e.target.checked }));
}

function showDisplay() {
  const body = openSheet('Display', displaySettingsHtml(settings, book.type));
  bindDisplaySettings(body, async (s, patch) => {
    settings = { ...s };
    applyAppTheme(s.theme);
    applyLayoutVars();
    if ('keepAwake' in patch) s.keepAwake ? requestWakeLock() : releaseWakeLock();
    await engine.applySettings({ ...s });
  });
}

// ---------------------------------------------------------------- read aloud
async function startTts(from) {
  if (!speaker.supported) { toast('Read-aloud is not supported in this browser'); return; }
  const s = await getSettings();
  speaker.rate = s.ttsRate; speaker.pitch = s.ttsPitch; speaker.voiceURI = s.ttsVoice;
  $('#t-rate').value = String(s.ttsRate);
  if (!$('#t-rate').value) $('#t-rate').value = '1';
  showTtsBar();
  try {
    await speaker.start(engine.ttsProvider(from));
  } catch (e) { toast(e.message); hideTtsBar(); }
}

function showTtsBar() { $('#tts-bar').classList.remove('hidden'); $('#r-listen').classList.add('on'); }
function hideTtsBar() { $('#tts-bar').classList.add('hidden'); $('#r-listen').classList.remove('on'); }

function voicePicker() {
  const voices = speaker.voices || [];
  const lang = (book?.language || navigator.language || 'en').slice(0, 2);
  const sorted = [...voices].sort((a, b) => (b.lang.startsWith(lang) - a.lang.startsWith(lang)));
  const body = openSheet('Voice', `
    <div class="field"><label for="v-sel">Voice</label><select id="v-sel"><option value="">Device default</option>
      ${sorted.map(v => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === speaker.voiceURI ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · online'}</option>`).join('')}</select></div>
    <div class="field"><span class="lbl">Pitch</span><input type="range" id="v-pitch" min="0.6" max="1.6" step="0.1" value="${speaker.pitch}" style="width:100%"></div>
    <p class="hint">Voices come from your phone or computer. On Android you can add better voices in Settings → Text-to-speech (e.g. Google voices, Hindi included). Voices marked "online" need internet.</p>
    <div class="btn-row"><button class="btn" id="v-test">${icon('play')} Test voice</button></div>`);
  $('#v-sel').onchange = async (e) => { speaker.setVoice(e.target.value); await setSettings({ ttsVoice: e.target.value }); };
  $('#v-pitch').onchange = async (e) => { speaker.setPitch(+e.target.value); await setSettings({ ttsPitch: +e.target.value }); };
  $('#v-test').onclick = () => {
    if (speaker.state === 'playing') speaker.pause();
    const u = new SpeechSynthesisUtterance('This is how your books will sound.');
    const v = speaker.voice; if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = speaker.rate; u.pitch = speaker.pitch;
    speechSynthesis.speak(u);
  };
}

function sleepPicker() {
  const opts = [[0, 'Off'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [-1, 'End of chapter / page']];
  const body = openSheet('Sleep timer', `<ul class="list">${opts.map(([v, l]) => `<li><button data-v="${v}">${esc(l)}</button></li>`).join('')}</ul>`);
  body.onclick = (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    speaker.setSleep(+b.dataset.v);
    closeSheet();
    toast(+b.dataset.v ? `Sleep timer: ${b.textContent}` : 'Sleep timer off');
  };
}

speaker.addEventListener('state', () => {
  $('#t-play').innerHTML = icon(speaker.state === 'playing' ? 'pause' : 'play');
  if (speaker.state === 'playing') requestWakeLock();
  else if (!settings?.keepAwake) releaseWakeLock();
  if (speaker.state === 'stopped') { engine?.clearTts?.(); }
});
speaker.addEventListener('sleep', () => {
  $('#t-sleep-label').textContent = speaker.sleepAt === -1 ? 'ch' : speaker.sleepAt ? Math.round((speaker.sleepAt - Date.now()) / 60000) + 'm' : '';
  $('#t-sleep').classList.toggle('on', !!speaker.sleepAt);
});
setInterval(() => { if (speaker.sleepAt > 0) $('#t-sleep-label').textContent = Math.max(0, Math.ceil((speaker.sleepAt - Date.now()) / 60000)) + 'm'; }, 20000);

// ---------------------------------------------------------------- reading time + wake lock
function startReadingClock() {
  stopReadingClock();
  lastActivity = Date.now();
  let last = Date.now();
  readTimer = setInterval(() => {
    const now = Date.now();
    const active = document.visibilityState === 'visible' && (now - lastActivity < 3 * 60000 || speaker.state === 'playing');
    if (active && book) addReadingTime(book.id, Math.round((now - last) / 1000));
    last = now;
  }, 30000);
}
function stopReadingClock() { clearInterval(readTimer); readTimer = null; }

async function requestWakeLock() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {}
}
function releaseWakeLock() { try { wakeLock?.release(); } catch {} wakeLock = null; }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && engine && (settings?.keepAwake || speaker.state === 'playing')) requestWakeLock();
});

// ---------------------------------------------------------------- wiring
export function initReader({ onBack }) {
  $('#r-back').onclick = onBack;
  $('#r-toc').onclick = showToc;
  $('#r-search').onclick = showSearch;
  $('#r-notes').onclick = () => showNotes();
  $('#r-display').onclick = showDisplay;
  $('#r-bookmark').onclick = toggleBookmark;
  $('#r-listen').onclick = () => {
    if (speaker.state === 'stopped') startTts();
    else $('#tts-bar').classList.toggle('hidden');
  };

  $('#t-play').onclick = () => speaker.toggle();
  $('#t-prev').onclick = () => speaker.skip(-1);
  $('#t-next').onclick = () => speaker.skip(1);
  $('#t-close').onclick = () => { speaker.stop(); hideTtsBar(); };
  $('#t-rate').onchange = async (e) => { speaker.setRate(+e.target.value); await setSettings({ ttsRate: +e.target.value }); };
  $('#t-voice').onclick = voicePicker;
  $('#t-sleep').onclick = sleepPicker;

  $$('#sel-bar .swatch').forEach(b => b.addEventListener('click', () => highlight(b.dataset.color)));
  $('#s-note').onclick = () => highlight('yellow', true);
  $('#s-copy').onclick = async () => {
    if (!selection) return;
    toast(await copyText(selection.text) ? 'Copied' : 'Could not copy');
    selection?.clear?.(); hideSelBar();
  };
  $('#s-listen').onclick = () => {
    const sel = selection;
    sel?.clear?.(); hideSelBar();
    startTts(sel.anchor.cfi || { page: sel.anchor.page, text: sel.text });
  };
  $('#s-close').onclick = () => { selection?.clear?.(); hideSelBar(); dict.closeAll(); };
  $('#s-define').onclick = () => {
    if (!selection) return;
    const r = selection.rect || { left: innerWidth / 2 - 50, right: innerWidth / 2 + 50, top: innerHeight / 2, bottom: innerHeight / 2 + 20 };
    dict.openLayer(selection.text, r, 0);
  };

  const slider = $('#r-progress');
  slider.addEventListener('input', () => { sliderDragging = true; $('#r-pageinfo').textContent = Math.round(slider.value / 10) + '%'; });
  slider.addEventListener('change', () => { sliderDragging = false; engine?.goTo({ percent: slider.value / 1000 }); });

  $('#z-in').onclick = async () => { const z = engine.setZoom(engine.zoom * 1.2); await updateBook(book.id, { pdfZoom: z }, { silent: true }); };
  $('#z-out').onclick = async () => { const z = engine.setZoom(engine.zoom / 1.2); await updateBook(book.id, { pdfZoom: z }, { silent: true }); };

  document.addEventListener('keydown', (e) => { if (engine && !$('#reader').classList.contains('hidden') && $('#sheet').classList.contains('hidden')) onKey(e); });
  window.addEventListener('pagehide', () => savePosition());
}

// Copy to the clipboard; falls back to the older method where the clipboard API isn't allowed.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  Object.assign(ta.style, { position: 'fixed', top: '0', left: '0', opacity: '0', userSelect: 'text', webkitUserSelect: 'text' });
  document.body.appendChild(ta);
  ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
