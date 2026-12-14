// Google Drive storage, straight from the browser (no server needed).
// Books go into a visible "My Book Reader" folder in your Drive.
// Progress, bookmarks, highlights and settings go into a hidden app-data file.
//
// Scopes used:
//   drive.file    – the app only sees files it created itself (not the rest of your Drive)
//   drive.appdata – a hidden folder only this app can read (for sync.json)

const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const LS_TOKEN = 'br.drive.token';
const LS_CONNECTED = 'br.drive.connected';
const LS_CLIENT = 'br.drive.clientId';
const LS_FOLDER = 'br.drive.folderId';

export class NeedsAuth extends Error { constructor() { super('Google Drive sign-in needed'); this.name = 'NeedsAuth'; } }

export const drive = {
  get clientId() { return localStorage.getItem(LS_CLIENT) || window.BOOK_READER_CONFIG?.googleClientId || ''; },
  set clientId(v) { v ? localStorage.setItem(LS_CLIENT, v.trim()) : localStorage.removeItem(LS_CLIENT); this._tokenClient = null; },
  get configured() { return !!this.clientId; },
  get connected() { return localStorage.getItem(LS_CONNECTED) === '1'; },
  get folderName() { return window.BOOK_READER_CONFIG?.driveFolderName || 'My Book Reader'; },

  get token() {
    try {
      const t = JSON.parse(localStorage.getItem(LS_TOKEN) || 'null');
      if (t && t.expires_at > Date.now() + 60_000) return t.access_token;
    } catch {}
    return null;
  },
  get hasValidToken() { return !!this.token; },

  _loadGis() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (this._gisPromise) return this._gisPromise;
    this._gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { this._gisPromise = null; reject(new Error('Could not load Google sign-in (are you offline?)')); };
      document.head.appendChild(s);
    });
    return this._gisPromise;
  },

  // Preload the Google script so the sign-in popup opens instantly on tap.
  preload() { if (this.configured && navigator.onLine) this._loadGis().catch(() => {}); },

  // Must be called from a tap/click (browsers block pop-ups otherwise).
  async signIn({ forceConsent = false } = {}) {
    if (!this.configured) throw new Error('Add your Google Client ID in Settings → Google Drive first');
    await this._loadGis();
    return new Promise((resolve, reject) => {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: this.clientId,
        scope: SCOPES,
        callback: (resp) => {
          if (resp.error) return reject(new Error(resp.error_description || resp.error));
          if (!window.google.accounts.oauth2.hasGrantedAllScopes(resp, ...SCOPES.split(' '))) {
            return reject(new Error('Please allow both Google Drive permissions so the app can sync'));
          }
          localStorage.setItem(LS_TOKEN, JSON.stringify({ access_token: resp.access_token, expires_at: Date.now() + (resp.expires_in || 3600) * 1000 }));
          localStorage.setItem(LS_CONNECTED, '1');
          resolve(resp.access_token);
        },
        error_callback: (err) => reject(new Error(err?.message || err?.type || 'Sign-in was cancelled')),
      });
      client.requestAccessToken({ prompt: forceConsent || !this.connected ? 'consent' : '' });
    });
  },

  signOut() {
    const t = this.token;
    if (t && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(t, () => {});
    localStorage.removeItem(LS_TOKEN);
    localStorage.removeItem(LS_CONNECTED);
    localStorage.removeItem(LS_FOLDER);
  },

  async _fetch(url, opts = {}) {
    const t = this.token;
    if (!t) throw new NeedsAuth();
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${t}` } });
    if (res.status === 401) { localStorage.removeItem(LS_TOKEN); throw new NeedsAuth(); }
    if (!res.ok) {
      let msg = `${res.status}`;
      try { const j = await res.json(); msg = j.error?.message || msg; } catch {}
      throw new Error('Google Drive: ' + msg);
    }
    return res;
  },
  async _json(url, opts) { return (await this._fetch(url, opts)).json(); },

  async about() {
    return this._json(`${API}/about?fields=user(displayName,emailAddress),storageQuota`);
  },

  async ensureFolder() {
    const cached = localStorage.getItem(LS_FOLDER);
    if (cached) {
      try {
        const f = await this._json(`${API}/files/${cached}?fields=id,trashed`);
        if (!f.trashed) return cached;
      } catch (e) { if (e instanceof NeedsAuth) throw e; }
    }
    const q = encodeURIComponent(`name='${this.folderName.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const found = await this._json(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
    let id = found.files?.[0]?.id;
    if (!id) {
      const f = await this._json(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.folderName, mimeType: 'application/vnd.google-apps.folder' }),
      });
      id = f.id;
    }
    localStorage.setItem(LS_FOLDER, id);
    return id;
  },

  async listBooks() {
    const folder = await this.ensureFolder();
    const files = [];
    let pageToken = '';
    do {
      const q = encodeURIComponent(`'${folder}' in parents and trashed=false`);
      const r = await this._json(`${API}/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,size,mimeType,appProperties,modifiedTime)${pageToken ? '&pageToken=' + pageToken : ''}`);
      files.push(...(r.files || []));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return files;
  },

  // Resumable upload works for big files too.
  async uploadBook(rec, blob, onProgress) {
    const folder = await this.ensureFolder();
    const meta = { name: rec.fileName || `${rec.title}.${rec.type}`, parents: [folder], appProperties: { bookId: rec.id, bookType: rec.type } };
    const start = await this._fetch(`${UPLOAD}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type, 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify(meta),
    });
    const location = start.headers.get('Location');
    if (!location) throw new Error('Google Drive did not accept the upload');
    const res = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', location);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve(JSON.parse(xhr.responseText)) : reject(new Error('Upload failed: ' + xhr.status));
      xhr.onerror = () => reject(new Error('Upload failed (network)'));
      xhr.send(blob);
    });
    return res.id;
  },

  async download(fileId, onProgress) {
    const res = await this._fetch(`${API}/files/${fileId}?alt=media`);
    const total = +res.headers.get('Content-Length') || 0;
    if (!res.body || !total || !onProgress) return res.blob();
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      onProgress(got / total);
    }
    return new Blob(chunks, { type: res.headers.get('Content-Type') || '' });
  },

  async remove(fileId) {
    try { await this._fetch(`${API}/files/${fileId}`, { method: 'DELETE' }); }
    catch (e) { if (!/404/.test(e.message)) throw e; }
  },

  // ----- hidden sync file -----
  async _syncFileId() {
    if (this._syncId) return this._syncId;
    const r = await this._json(`${API}/files?spaces=appDataFolder&q=${encodeURIComponent("name='sync.json'")}&fields=files(id)`);
    this._syncId = r.files?.[0]?.id || null;
    return this._syncId;
  },
  async readSync() {
    const id = await this._syncFileId();
    if (!id) return null;
    try { return await (await this._fetch(`${API}/files/${id}?alt=media`)).json(); }
    catch (e) { if (e instanceof NeedsAuth) throw e; return null; }
  },
  async writeSync(data) {
    const id = await this._syncFileId();
    const boundary = 'br' + Math.random().toString(36).slice(2);
    const meta = id ? {} : { name: 'sync.json', parents: ['appDataFolder'] };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}\r\n--${boundary}--`;
    const url = id ? `${UPLOAD}/files/${id}?uploadType=multipart&fields=id` : `${UPLOAD}/files?uploadType=multipart&fields=id`;
    const r = await this._json(url, { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
    this._syncId = r.id;
  },
};
