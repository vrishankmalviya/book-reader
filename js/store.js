// Data model on top of IndexedDB. Every change stamps updatedAt so Drive sync can merge devices.
import { db } from './db.js';
import { uid } from './util.js';

export const events = new EventTarget();
const changed = (what) => events.dispatchEvent(new CustomEvent('change', { detail: what }));

export const DEFAULT_SETTINGS = {
  theme: 'light',            // light | sepia | dark | black
  fontSize: 100,             // percent
  fontFamily: 'Georgia, serif',
  lineHeight: 1.6,
  margin: 'medium',          // small | medium | large
  flow: 'paginated',         // paginated | scrolled
  justify: false,
  ttsRate: 1,
  ttsPitch: 1,
  ttsVoice: '',
  librarySort: 'recent',     // recent | title | author | added | progress
  pdfFit: 'width',           // width | page
  keepAwake: false,
  holdLookup: true,          // hold a word to see its meaning
  autoUpload: true,          // upload new books to Google Drive automatically
  updatedAt: 0,
};

// ---------- settings ----------
let settingsCache = null;
export async function getSettings() {
  if (!settingsCache) settingsCache = { ...DEFAULT_SETTINGS, ...(await db.getMeta('settings', {})) };
  return settingsCache;
}
export async function setSettings(patch, { silent = false, fromSync = false } = {}) {
  const s = await getSettings();
  Object.assign(s, patch);
  if (!fromSync) s.updatedAt = Date.now();
  await db.setMeta('settings', s);
  if (!silent) changed('settings');
  return s;
}

// ---------- books ----------
export async function listBooks({ includeDeleted = false } = {}) {
  const all = await db.all('books');
  return includeDeleted ? all : all.filter(b => !b.deleted);
}
export const getBook = (id) => db.get('books', id);

export async function saveBook(book, { touch = true, silent = false } = {}) {
  if (touch) book.updatedAt = Date.now();
  await db.put('books', book);
  if (!silent) changed('books');
  return book;
}

export async function updateBook(id, patch, opts) {
  const b = await getBook(id);
  if (!b) return null;
  Object.assign(b, patch);
  return saveBook(b, opts);
}

export async function deleteBook(id, { keepCloud = true } = {}) {
  const b = await getBook(id);
  if (!b) return;
  await db.del('files', id);
  await db.delMeta('locations:' + id);
  // Keep a "tombstone" so other devices learn the book was removed.
  b.deleted = true;
  b.hasLocal = false;
  b.removeFromCloud = !keepCloud;
  await saveBook(b);
}

// Free up space on this device but keep the book in Google Drive.
export async function removeLocalCopy(id) {
  await db.del('files', id);
  const b = await getBook(id);
  if (b) { b.hasLocal = false; await saveBook(b, { touch: false }); }
}

export const getFile = async (id) => (await db.get('files', id))?.blob || null;
export async function putFile(id, blob) {
  await db.put('files', { id, blob });
}

// ---------- annotations (bookmarks + highlights/notes) ----------
export async function listAnnotations(bookId, { includeDeleted = false } = {}) {
  const all = bookId ? await db.byIndex('annotations', 'bookId', bookId) : await db.all('annotations');
  return includeDeleted ? all : all.filter(a => !a.deleted);
}
export async function addAnnotation(a) {
  const now = Date.now();
  const rec = { id: uid(), createdAt: now, updatedAt: now, deleted: false, ...a };
  await db.put('annotations', rec);
  changed('annotations');
  return rec;
}
export async function updateAnnotation(id, patch) {
  const a = await db.get('annotations', id);
  if (!a) return null;
  Object.assign(a, patch, { updatedAt: Date.now() });
  await db.put('annotations', a);
  changed('annotations');
  return a;
}
export async function removeAnnotation(id) {
  return updateAnnotation(id, { deleted: true });
}

// ---------- reading statistics ----------
export async function addReadingTime(bookId, seconds) {
  if (seconds <= 0) return;
  const day = new Date().toISOString().slice(0, 10);
  const stats = await db.getMeta('stats', { days: {} });
  stats.days[day] = (stats.days[day] || 0) + seconds;
  await db.setMeta('stats', stats);
  const b = await getBook(bookId);
  if (b) { b.readingTime = (b.readingTime || 0) + seconds; await saveBook(b, { silent: true }); }
}
export const getStats = () => db.getMeta('stats', { days: {} });

// ---------- whole-library snapshot (backup + sync) ----------
export async function exportSnapshot() {
  const books = (await listBooks({ includeDeleted: true })).map(b => ({ ...b, hasLocal: undefined }));
  return {
    app: 'book-reader',
    version: 1,
    exportedAt: Date.now(),
    settings: await getSettings(),
    stats: await getStats(),
    books,
    annotations: await listAnnotations(null, { includeDeleted: true }),
  };
}

// Merge another device's snapshot into ours: newest updatedAt wins, per record.
export async function mergeSnapshot(snap) {
  if (!snap || snap.app !== 'book-reader') throw new Error('Not a Book Reader backup');
  let changes = 0;
  for (const rb of snap.books || []) {
    const lb = await getBook(rb.id);
    if (!lb) {
      await db.put('books', { ...rb, hasLocal: false });
      changes++;
    } else if ((rb.updatedAt || 0) > (lb.updatedAt || 0)) {
      const merged = { ...lb, ...rb, hasLocal: lb.hasLocal, driveId: rb.driveId || lb.driveId };
      if (rb.deleted && lb.hasLocal) { await db.del('files', rb.id); merged.hasLocal = false; }
      await db.put('books', merged);
      changes++;
    } else if (!lb.driveId && rb.driveId) {
      lb.driveId = rb.driveId;
      await db.put('books', lb);
    }
  }
  for (const ra of snap.annotations || []) {
    const la = await db.get('annotations', ra.id);
    if (!la || (ra.updatedAt || 0) > (la.updatedAt || 0)) { await db.put('annotations', ra); changes++; }
  }
  if (snap.settings && (snap.settings.updatedAt || 0) > ((await getSettings()).updatedAt || 0)) {
    await setSettings(snap.settings, { silent: true, fromSync: true });
    changes++;
  }
  if (snap.stats?.days) {
    const ours = await getStats();
    for (const [d, s] of Object.entries(snap.stats.days)) ours.days[d] = Math.max(ours.days[d] || 0, s);
    await db.setMeta('stats', ours);
  }
  if (changes) changed('sync');
  return changes;
}
