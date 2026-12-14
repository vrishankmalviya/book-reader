// Keeps this device and Google Drive in step.
import { drive, NeedsAuth } from './drive.js';
import { listBooks, getBook, saveBook, getFile, exportSnapshot, mergeSnapshot, events, getSettings } from './store.js';
import { debounce } from './util.js';

export const syncState = new EventTarget();
let running = null;
let lastStatus = { state: 'idle', at: 0, message: '' };

function status(state, message = '') {
  lastStatus = { state, message, at: Date.now() };
  syncState.dispatchEvent(new CustomEvent('status', { detail: lastStatus }));
}
export const getSyncStatus = () => lastStatus;

export async function syncNow({ interactive = false, onProgress } = {}) {
  if (running) return running;
  running = (async () => {
    if (!drive.configured) { status('off'); return { skipped: 'not-configured' }; }
    if (!navigator.onLine) { status('offline', 'Offline'); return { skipped: 'offline' }; }
    if (!drive.hasValidToken) {
      if (!interactive) { status('needs-auth', 'Tap to sign in again'); return { skipped: 'needs-auth' }; }
      await drive.signIn();
    }
    status('syncing', 'Syncing…');
    const report = { pulled: 0, uploaded: 0, removed: 0, found: 0 };

    // 1. bring in changes made on other devices
    const remote = await drive.readSync();
    if (remote) report.pulled = await mergeSnapshot(remote);

    // 2. see which books exist in the Drive folder
    const files = await drive.listBooks();
    const byBookId = new Map(files.filter(f => f.appProperties?.bookId).map(f => [f.appProperties.bookId, f]));
    for (const [bookId, f] of byBookId) {
      const b = await getBook(bookId);
      if (!b) {
        // uploaded from another device before its notes were synced
        await saveBook({
          id: bookId, type: f.appProperties.bookType || (f.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'epub'),
          fileName: f.name, size: +f.size || 0, title: f.name.replace(/\.(epub|pdf)$/i, ''), author: '', cover: null,
          addedAt: Date.parse(f.modifiedTime) || Date.now(), lastOpened: 0, progress: 0, position: null, readingTime: 0,
          status: 'unread', driveId: f.id, hasLocal: false, deleted: false,
        }, { silent: true });
        report.found++;
      } else if (b.driveId !== f.id && !b.deleted) {
        b.driveId = f.id;
        await saveBook(b, { touch: false, silent: true });
      }
    }

    // 3. apply "delete everywhere", forget Drive copies that were removed by hand, upload new books
    const settings = await getSettings();
    const books = await listBooks({ includeDeleted: true });
    let i = 0;
    // books from the website's books/ folder are not copied to Drive (every device gets them from the website)
    const toUpload = books.filter(b => !b.deleted && b.hasLocal && !b.serverPath && (!b.driveId || !files.some(f => f.id === b.driveId)));
    for (const b of books) {
      if (b.deleted && b.removeFromCloud && b.driveId) {
        await drive.remove(b.driveId);
        b.driveId = null; b.removeFromCloud = false;
        await saveBook(b, { silent: true });
        report.removed++;
      } else if (!b.deleted && b.driveId && !byBookId.has(b.id)) {
        // the file was deleted from Drive manually
        b.driveId = null;
        await saveBook(b, { touch: false, silent: true });
        if (!b.hasLocal) { b.deleted = true; await saveBook(b, { silent: true }); }
      }
    }
    if (settings.autoUpload !== false) {
      for (const b of toUpload) {
        const blob = await getFile(b.id);
        if (!blob) continue;
        i++;
        status('syncing', `Uploading ${i}/${toUpload.length}: ${b.title}`);
        b.driveId = await drive.uploadBook(b, blob, p => onProgress?.(b, p));
        await saveBook(b, { touch: false, silent: true });
        report.uploaded++;
      }
    }

    // 4. publish our state for other devices
    await drive.writeSync(await exportSnapshot());
    status('ok', 'Synced');
    events.dispatchEvent(new CustomEvent('change', { detail: 'sync' }));
    return report;
  })();
  try {
    return await running;
  } catch (e) {
    status(e instanceof NeedsAuth ? 'needs-auth' : 'error', e instanceof NeedsAuth ? 'Tap to sign in again' : e.message);
    throw e;
  } finally {
    running = null;
  }
}

// Upload a single book right away (used after importing).
export async function uploadIfConnected(book) {
  if (!drive.hasValidToken || book.driveId) return;
  const settings = await getSettings();
  if (settings.autoUpload === false) return;
  scheduleSync(1500);
}

// Quiet background sync after changes (only while signed in).
const debounced = debounce(() => { if (drive.hasValidToken) syncNow().catch(() => {}); }, 45000);
let timer;
export function scheduleSync(ms) {
  if (!ms) return debounced();
  clearTimeout(timer);
  timer = setTimeout(() => { if (drive.hasValidToken) syncNow().catch(() => {}); }, ms);
}

export function startAutoSync() {
  events.addEventListener('change', (e) => { if (e.detail !== 'sync') scheduleSync(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && drive.hasValidToken) syncNow().catch(() => {});
    if (document.visibilityState === 'visible' && drive.hasValidToken) scheduleSync(2000);
  });
  window.addEventListener('online', () => scheduleSync(2000));
  if (drive.hasValidToken) scheduleSync(1500);
  else if (drive.connected) status('needs-auth', 'Tap to sign in again');
  else status(drive.configured ? 'disconnected' : 'off');
}
