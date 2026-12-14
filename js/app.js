// App start-up: routing between library and reader, importing files, install + offline.
import { $, toast } from './util.js';
import { hydrateIcons, icon } from './icons.js';
import { requestPersistence } from './db.js';
import { events, getSettings } from './store.js';
import { importFile } from './importer.js';
import { initSheet, closeSheet, isSheetOpen, busy } from './ui.js';
import { initLibrary, renderLibrary } from './library.js';
import { initReader, openReader, closeReader, readerOpen } from './reader.js';
import { showSettings, showStats, showAllNotes, showDrive, runSync } from './panels.js';
import { drive } from './drive.js';
import { startAutoSync, syncState, uploadIfConnected } from './sync.js';
import { applyAppTheme } from './theme.js';
import { checkServerBooks } from './server-books.js';
import { requireUnlock } from './lock.js';

// ---------- routing: #/ = library, #/read/<id> = reader ----------
async function route() {
  const m = location.hash.match(/^#\/read\/([\w-]+)/);
  if (m) {
    if (readerOpen()) closeReader();
    const ok = await openReader(m[1]);
    if (!ok && location.hash.startsWith('#/read/')) location.replace('#/');
  } else {
    if (readerOpen()) closeReader();
    $('#reader').classList.add('hidden');
    $('#library').classList.remove('hidden');
    renderLibrary();
  }
}

function openBook(id, opts = {}) {
  if (opts.downloadOnly) {
    // download without opening
    return openReader(id, { downloadOnly: true }).then(() => renderLibrary());
  }
  location.hash = `#/read/${id}`;
}

// ---------- adding books ----------
async function addFiles(files) {
  files = files.filter(f => /\.(epub|pdf)$/i.test(f.name) || /epub|pdf/.test(f.type));
  if (!files.length) { toast('Please choose EPUB or PDF files'); return; }
  let added = 0, dup = 0;
  for (let i = 0; i < files.length; i++) {
    busy(`Adding ${i + 1} of ${files.length}: ${files[i].name}`);
    try {
      const { book, isNew } = await importFile(files[i]);
      isNew ? added++ : dup++;
      uploadIfConnected(book);
    } catch (e) {
      console.error(e);
      toast(e.message || `Could not add ${files[i].name}`, 4000);
    }
  }
  busy(false);
  renderLibrary();
  if (added || dup) toast(`${added} book${added === 1 ? '' : 's'} added${dup ? `, ${dup} already in library` : ''}`);
}

function initDragDrop() {
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); depth = 0; document.body.classList.remove('dragging');
    if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
  });
}

// ---------- sync button ----------
function initSyncButton() {
  const btn = $('#btn-sync');
  const paint = (st) => {
    const map = { ok: 'cloudOk', syncing: 'sync', error: 'cloud', 'needs-auth': 'cloud', offline: 'cloud', disconnected: 'cloud', off: 'cloud', idle: 'cloud' };
    btn.innerHTML = icon(map[st.state] || 'cloud') + (st.state === 'ok' ? '<span class="badge"></span>' : (st.state === 'needs-auth' || st.state === 'error') ? '<span class="badge warn"></span>' : '');
    btn.title = st.message || 'Google Drive sync';
    btn.classList.toggle('on', st.state === 'syncing');
  };
  syncState.addEventListener('status', (e) => { paint(e.detail); if (e.detail.state === 'ok') renderLibrary(); });
  btn.addEventListener('click', () => {
    if (!drive.configured || !drive.connected) showDrive();
    else runSync(true);
  });
}

// ---------- install (PWA) ----------
function initInstall() {
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    $('#btn-install').classList.remove('hidden');
  });
  $('#btn-install').addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    $('#btn-install').classList.add('hidden');
  });
  // "Open with" from the computer when installed (Chrome/Edge desktop)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files?.length) return;
      const files = await Promise.all(params.files.map(h => h.getFile()));
      await addFiles(files);
    });
  }
}

// ---------- offline support + updates ----------
// Runs before the password screen, so updates also arrive while the app is locked.
function registerOffline() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  const hadController = !!navigator.serviceWorker.controller;
  // A new version took over: while still on the password / setup screen, switch to it at once.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && document.documentElement.classList.contains('locked') && !sessionStorage.getItem('br-reloaded')) {
      sessionStorage.setItem('br-reloaded', '1');
      location.reload();
    }
  });
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.update().catch(() => {});
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) toast('App updated – reopen to use the new version', 5000);
      });
    });
  }).catch(err => console.warn('Service worker failed', err));
}

// ---------- start ----------
async function main() {
  registerOffline();
  await requireUnlock();   // password screen first; nothing else starts until it's unlocked
  hydrateIcons();
  initSheet();
  const s = await getSettings();
  applyAppTheme(s.theme);
  initLibrary({ openBook, addFiles });
  initReader({ onBack: () => { if (window.__cameFromLibrary) history.back(); else location.hash = '#/'; } });
  $('#btn-settings').onclick = showSettings;
  $('#btn-stats').onclick = showStats;
  $('#btn-notes').onclick = () => showAllNotes({ openBook });
  initSyncButton();
  initDragDrop();
  initInstall();

  window.addEventListener('hashchange', (e) => {
    window.__cameFromLibrary = /#\/read\//.test(location.hash) && !/#\/read\//.test(new URL(e.oldURL).hash);
    route();
  });
  window.addEventListener('popstate', () => {
    if (window.__ignorePop) { window.__ignorePop = false; return; }
    if (isSheetOpen()) closeSheet(true);
  });
  events.addEventListener('change', (e) => {
    if (['books', 'sync', 'annotations'].includes(e.detail) && !readerOpen()) renderLibrary();
  });

  requestPersistence();
  drive.preload();
  startAutoSync();
  if (!location.hash) history.replaceState(null, '', '#/');
  await route();
  // books placed in the website's books/ folder
  checkServerBooks({ force: true });
  window.addEventListener('online', () => checkServerBooks());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkServerBooks(); });
}

main().catch((e) => { console.error(e); toast('Something went wrong: ' + e.message, 6000); });
