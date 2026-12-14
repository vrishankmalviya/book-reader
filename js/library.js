// Library screen: shelf, search, filters, book details.
import { $, $$, esc, fmtBytes, fmtDate, fmtDuration, toast } from './util.js';
import { icon } from './icons.js';
import { listBooks, getBook, updateBook, deleteBook, removeLocalCopy, getSettings, setSettings, listAnnotations } from './store.js';
import { openSheet, closeSheet, closeSheetThen } from './ui.js';
import { drive } from './drive.js';

let filter = 'all';
let query = '';

function coverHtml(b) {
  const img = b.cover ? `<img src="${b.cover}" alt="" loading="lazy">` : `<div class="fallback">${esc(b.title)}<small>${esc(b.author || '')}</small></div>`;
  const cloud = !b.hasLocal ? `<span class="cloudmark" title="${b.serverPath ? 'On the website' : 'In Google Drive'} – tap to download">${icon('cloudDown')}</span>`
    : b.driveId ? `<span class="cloudmark" title="Backed up to Google Drive">${icon('cloudOk')}</span>` : '';
  return `<div class="cover">${img}<span class="type">${b.type.toUpperCase()}</span>${cloud}</div>`;
}

const pct = (b) => Math.round((b.progress || 0) * 100);

function sortBooks(books, sort) {
  const by = {
    recent: (a, b) => (b.lastOpened || 0) - (a.lastOpened || 0) || (b.addedAt - a.addedAt),
    added: (a, b) => b.addedAt - a.addedAt,
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => (a.author || '~').localeCompare(b.author || '~') || a.title.localeCompare(b.title),
    progress: (a, b) => (b.progress || 0) - (a.progress || 0),
  }[sort] || (() => 0);
  return books.sort(by);
}

export async function renderLibrary() {
  const settings = await getSettings();
  $('#lib-sort').value = settings.librarySort;
  const all = await listBooks();
  const q = query.toLowerCase();
  let books = all.filter(b => {
    if (q && !(`${b.title} ${b.author}`.toLowerCase().includes(q))) return false;
    switch (filter) {
      case 'reading': return b.status === 'reading' || (b.progress > 0 && b.progress < 0.99 && b.status !== 'finished');
      case 'unread': return !b.progress && b.status !== 'finished';
      case 'finished': return b.status === 'finished';
      case 'favorite': return b.favorite;
      case 'cloud': return !b.hasLocal;
      default: return true;
    }
  });
  books = sortBooks(books, settings.librarySort);

  // "Continue reading" card
  const last = all.filter(b => b.lastOpened && b.status !== 'finished').sort((a, b) => b.lastOpened - a.lastOpened)[0];
  $('#continue').innerHTML = last && !q && filter === 'all' ? `
    <div class="continue-card" data-id="${last.id}">
      ${coverHtml(last)}
      <div class="info">
        <small>Continue reading</small>
        <h3>${esc(last.title)}</h3>
        <p>${esc(last.author || '')}${last.author ? ' · ' : ''}${pct(last)}%${last.readingTime ? ` · ${fmtDuration(last.readingTime)} read` : ''}</p>
        <div class="bar"><span style="width:${pct(last)}%"></span></div>
      </div>
    </div>` : '';

  $('#book-grid').innerHTML = books.map(b => `
    <div class="card${b.hasLocal ? '' : ' remote'}" data-id="${b.id}">
      ${coverHtml(b)}
      <div class="bar"><span style="width:${pct(b)}%"></span></div>
      <h3>${b.favorite ? `<span class="fav">♥</span> ` : ''}${esc(b.title)}</h3>
      <p>${esc(b.author || '') || '&nbsp;'}</p>
      <button class="icon more" data-more="${b.id}" aria-label="Book options">${icon('more')}</button>
    </div>`).join('');
  $('#empty').classList.toggle('hidden', all.length > 0);
  if (all.length && !books.length) $('#book-grid').innerHTML = `<p class="hint" style="grid-column:1/-1">No books match.</p>`;
}

export function initLibrary({ openBook, addFiles }) {
  $('#lib-search').addEventListener('input', (e) => { query = e.target.value; renderLibrary(); });
  $('#lib-sort').addEventListener('change', async (e) => { await setSettings({ librarySort: e.target.value }, { silent: true }); renderLibrary(); });
  $$('#lib-filter button').forEach(b => b.addEventListener('click', () => {
    filter = b.dataset.f;
    $$('#lib-filter button').forEach(x => x.classList.toggle('on', x === b));
    renderLibrary();
  }));
  const onClick = (e) => {
    const more = e.target.closest('[data-more]');
    if (more) { e.stopPropagation(); return bookMenu(more.dataset.more, { openBook }); }
    const card = e.target.closest('[data-id]');
    if (card) openBook(card.dataset.id);
  };
  $('#book-grid').addEventListener('click', onClick);
  $('#continue').addEventListener('click', onClick);
  // long-press a cover for options
  let pressTimer;
  $('#book-grid').addEventListener('contextmenu', (e) => {
    const card = e.target.closest('[data-id]');
    if (card) { e.preventDefault(); bookMenu(card.dataset.id, { openBook }); }
  });
  $('#book-grid').addEventListener('touchstart', (e) => {
    const card = e.target.closest('[data-id]');
    if (!card) return;
    pressTimer = setTimeout(() => { bookMenu(card.dataset.id, { openBook }); }, 600);
  }, { passive: true });
  ['touchend', 'touchmove', 'touchcancel'].forEach(t => $('#book-grid').addEventListener(t, () => clearTimeout(pressTimer), { passive: true }));

  $('#btn-add').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
}

async function bookMenu(id, { openBook }) {
  const b = await getBook(id);
  if (!b) return;
  const notes = await listAnnotations(id);
  const where = b.serverPath ? (b.hasLocal ? 'From the website · downloaded on this device' : 'On the website · not downloaded yet')
    : b.hasLocal && b.driveId ? 'On this device + Google Drive' : b.hasLocal ? 'Only on this device' : 'Only in Google Drive';
  const html = `
    <div style="display:flex;gap:14px;align-items:flex-start">
      <div style="width:90px;flex:none">${coverHtml(b)}</div>
      <div style="min-width:0">
        <h3 style="margin:0 0 4px">${esc(b.title)}</h3>
        <div class="hint">${esc(b.author || 'Unknown author')}</div>
        <div class="hint" style="margin-top:8px">
          ${b.type.toUpperCase()} · ${fmtBytes(b.size)}${b.pages ? ` · ${b.pages} pages` : ''}<br>
          ${pct(b)}% read · ${fmtDuration(b.readingTime)} reading time<br>
          ${notes.filter(n => n.kind === 'highlight').length} highlights · ${notes.filter(n => n.kind === 'bookmark').length} bookmarks<br>
          Added ${fmtDate(b.addedAt)}${b.lastOpened ? ` · last read ${fmtDate(b.lastOpened)}` : ''}<br>
          ${where}
        </div>
      </div>
    </div>
    <div class="btn-row" style="margin-top:16px">
      <button class="btn primary" data-a="open">${icon('book')} ${b.hasLocal ? 'Read' : 'Download & read'}</button>
      <button class="btn" data-a="fav">${icon('heart')} ${b.favorite ? 'Unfavourite' : 'Favourite'}</button>
      <button class="btn" data-a="status">${b.status === 'finished' ? 'Mark as not finished' : 'Mark as finished'}</button>
    </div>
    <hr>
    <div class="field"><label>Title</label><input type="text" id="ed-title" value="${esc(b.title)}"></div>
    <div class="field"><label>Author</label><input type="text" id="ed-author" value="${esc(b.author || '')}"></div>
    <div class="btn-row"><button class="btn" data-a="save">${icon('edit')} Save details</button></div>
    <hr>
    <div class="btn-row">
      ${b.hasLocal && (b.driveId || b.serverPath) ? `<button class="btn" data-a="offload">Remove download (keep ${b.serverPath ? 'on the website' : 'in Drive'})</button>` : ''}
      ${!b.hasLocal && (b.driveId || b.serverPath) ? `<button class="btn" data-a="download">${icon('download')} Download to this device</button>` : ''}
      <button class="btn danger" data-a="delete">${icon('trash')} ${b.driveId ? 'Delete everywhere' : 'Delete book'}</button>
    </div>
    <p class="hint">Deleting also removes this book's highlights and progress${b.driveId ? ' and its copy in your Google Drive' : ''}.${b.serverPath ? ' It only hides the book in the app: the file stays in the books folder on GitHub.' : ''}</p>`;
  const body = openSheet('Book details', html);
  body.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'open') closeSheetThen(() => openBook(id));
    if (a === 'download') closeSheetThen(() => openBook(id, { downloadOnly: true }));
    if (a === 'fav') { await updateBook(id, { favorite: !b.favorite }); closeSheet(); }
    if (a === 'status') { await updateBook(id, b.status === 'finished' ? { status: b.progress ? 'reading' : 'unread' } : { status: 'finished' }); closeSheet(); }
    if (a === 'save') {
      await updateBook(id, { title: $('#ed-title').value.trim() || b.title, author: $('#ed-author').value.trim() });
      toast('Saved'); closeSheet();
    }
    if (a === 'offload') { await removeLocalCopy(id); toast(`Removed from this device. It stays ${b.serverPath ? 'on the website' : 'in Google Drive'}.`); closeSheet(); }
    if (a === 'delete') {
      if (!confirm(`Delete "${b.title}"${b.driveId ? ' from this device and Google Drive' : ''}?`)) return;
      await deleteBook(id, { keepCloud: false });
      const anns = await listAnnotations(id);
      const { removeAnnotation } = await import('./store.js');
      for (const n of anns) await removeAnnotation(n.id);
      toast('Book deleted');
      closeSheet();
      if (b.driveId && !drive.hasValidToken) toast('It will be removed from Drive at the next sync');
    }
  });
}
