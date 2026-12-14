// Service worker: makes the app open instantly and work offline.
// Bump VERSION whenever you change app files so phones pick up the update.
const VERSION = 'v8';
const CACHE = 'book-reader-' + VERSION;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/config.js', 'js/app.js', 'js/db.js', 'js/store.js', 'js/util.js', 'js/icons.js', 'js/ui.js', 'js/theme.js',
  'js/library.js', 'js/reader.js', 'js/panels.js', 'js/importer.js', 'js/engine-epub.js', 'js/engine-pdf.js',
  'js/tts.js', 'js/server-books.js', 'js/drive.js', 'js/sync.js', 'js/words.js', 'js/lock.js', 'js/dictionary.js', 'js/dict-ui.js',
  'vendor/epub.min.js', 'vendor/jszip.min.js', 'vendor/pdf.min.js', 'vendor/pdf.worker.min.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-512-maskable.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' = get every file fresh from the website, not from the browser's 10-minute cache
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('book-reader-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Google APIs go straight to the network
  // books/ folder: always fetch fresh (the app keeps downloaded books in its own storage)
  if (url.pathname.includes('/books/')) return;
  // Settings file (password code, Google Client ID): get the newest one when online
  if (url.pathname.endsWith('/js/config.js')) {
    e.respondWith(fetch(e.request.url, { cache: 'no-store' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('js/config.js', copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
    return;
  }
  // App files: serve from cache, refresh the cache in the background.
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    // 'no-cache' = always ask the website if the file changed (cheap when it hasn't)
    const network = fetch(e.request.url, { cache: 'no-cache' }).then((res) => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    }).catch(() => cached || cache.match('index.html'));
    return cached || network;
  }));
});
