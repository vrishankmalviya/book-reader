// Books from the website itself: any EPUB/PDF you put in the repo's `books/` folder shows up
// in the library on every device. A book downloads the first time you open it and is then
// kept on the device, so it works offline like any other book.
//
// How the app finds the files (first one that works):
//   1. books/books.json – optional list you write yourself: ["a.pdf", {"file": "b.epub", "title": "…", "author": "…"}]
//   2. the GitHub API, which lists the books/ folder of this site's repo (works on *.github.io)
//   3. the folder listing page of a local test server (python3 -m http.server)
import { sha256Hex } from './util.js';
import { listBooks, getBook, saveBook, events } from './store.js';

const FOLDER = 'books/';
const isBook = (name) => /\.(epub|pdf)$/i.test(name);
const typeOf = (name) => (/\.pdf$/i.test(name) ? 'pdf' : 'epub');
const baseTitle = (name) => name.replace(/\.(epub|pdf)$/i, '').replace(/[_]+/g, ' ').trim();

// owner/repo of the GitHub Pages site we're running on
function siteRepo() {
  const cfg = window.BOOK_READER_CONFIG?.booksRepo;
  if (cfg) return cfg;
  const m = location.hostname.match(/^([\w-]+)\.github\.io$/i);
  if (!m) return null;
  const seg = location.pathname.split('/').filter(Boolean)[0];
  return seg && !seg.includes('.') ? `${m[1]}/${seg}` : `${m[1]}/${m[1]}.github.io`;
}

async function fromJson() {
  const res = await fetch(FOLDER + 'books.json', { cache: 'no-cache' });
  if (!res.ok) return null;
  const list = await res.json();
  return list.map(x => (typeof x === 'string' ? { file: x } : x)).filter(x => x?.file && isBook(x.file));
}

async function fromGitHub() {
  const repo = siteRepo();
  if (!repo) return null;
  const res = await fetch(`https://api.github.com/repos/${repo}/contents/${FOLDER.slice(0, -1)}`, { cache: 'no-cache' });
  if (res.status === 404) return [];          // no books/ folder (yet)
  if (!res.ok) return null;                    // e.g. rate limit: try again later
  const list = await res.json();
  return Array.isArray(list) ? list.filter(f => f.type === 'file' && isBook(f.name)).map(f => ({ file: f.name, size: f.size })) : null;
}

async function fromFolderPage() {
  const res = await fetch(FOLDER, { cache: 'no-cache' });
  if (!res.ok || !/html/.test(res.headers.get('content-type') || '')) return null;
  const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
  const names = [...doc.querySelectorAll('a[href]')].map(a => decodeURIComponent(a.getAttribute('href').split(/[?#]/)[0])).filter(h => !h.includes('/') && isBook(h));
  return [...new Set(names)].map(file => ({ file }));
}

async function serverList() {
  for (const source of [fromJson, fromGitHub, fromFolderPage]) {
    try {
      const list = await source();
      if (list) return list;
    } catch {}
  }
  return null;
}

// The id comes from the file name, so progress and notes stay if you replace the file.
export const serverBookId = async (file) => 'web' + (await sha256Hex(new TextEncoder().encode(FOLDER + file))).slice(0, 21);

let lastCheck = 0;
let running = null;
export function checkServerBooks({ force = false } = {}) {
  if (running) return running;
  if (!navigator.onLine || (!force && Date.now() - lastCheck < 5 * 60 * 1000)) return Promise.resolve(0);
  running = (async () => {
    const list = await serverList();
    if (!list) return 0;                      // couldn't check: change nothing
    lastCheck = Date.now();
    let changes = 0;
    const ids = new Set();
    for (const item of list) {
      const id = await serverBookId(item.file);
      ids.add(id);
      const b = await getBook(id);
      if (b) {
        // fill in a title/author from books.json if the book was never edited in the app
        if (!b.hasLocal && item.title && b.title === baseTitle(item.file)) { b.title = item.title; b.author = item.author || b.author; await saveBook(b, { silent: true }); changes++; }
        continue;                              // already known (also if you deleted it in the app)
      }
      await saveBook({
        id, type: typeOf(item.file),
        fileName: item.file, serverPath: FOLDER + item.file,
        size: item.size || 0, title: item.title || baseTitle(item.file), author: item.author || '', cover: null,
        addedAt: Date.now(), lastOpened: 0, progress: 0, position: null, readingTime: 0,
        favorite: false, status: 'unread', driveId: null, hasLocal: false, deleted: false,
      }, { silent: true });
      changes++;
    }
    // the file was removed from the website: drop it here too, unless it's downloaded on this device
    for (const b of await listBooks()) {
      if (b.serverPath && !ids.has(b.id) && !b.hasLocal) { b.deleted = true; await saveBook(b, { silent: true }); changes++; }
    }
    if (changes) events.dispatchEvent(new CustomEvent('change', { detail: 'books' }));
    return changes;
  })().finally(() => { running = null; });
  return running;
}

// Download a website book, reporting progress 0..1.
export async function downloadServerBook(rec, onProgress) {
  const res = await fetch(rec.serverPath, { cache: 'no-cache' });
  if (!res.ok) throw new Error(res.status === 404 ? 'This book is no longer on the website' : `Download failed (${res.status})`);
  const total = +res.headers.get('content-length') || rec.size || 0;
  if (!res.body || !total) return res.blob();
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(Math.min(1, got / total));
  }
  return new Blob(parts, { type: res.headers.get('content-type') || '' });
}
