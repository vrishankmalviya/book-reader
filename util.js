export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export async function sha256Hex(buffer) {
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

let toastTimer;
export function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function fmtBytes(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

export function fmtDuration(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${sec}s`;
}

export function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Shrink an image (blob URL or canvas) to a small JPEG data URL for the library grid.
export async function thumbFromUrl(url, w = 240) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  return thumbFromSource(img, img.naturalWidth, img.naturalHeight, w);
}

export function thumbFromSource(src, sw, sh, w = 240) {
  const h = Math.round(w * (sh / sw));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.72);
}

// Split text into sentence-sized chunks for read-aloud.
export function splitSentences(text) {
  const out = [];
  const re = /[^.!?।॥\n]+(?:[.!?।॥]+["'”’)\]]*|\n|$)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (!m[0]) { re.lastIndex++; continue; }
    if (m[0].trim()) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }
  // Very long chunks make some phone voices stop mid-way, so cut them at commas/spaces.
  const res = [];
  for (const s of out) {
    if (s.text.length <= 220) { res.push(s); continue; }
    let start = 0;
    while (start < s.text.length) {
      let end = Math.min(start + 200, s.text.length);
      if (end < s.text.length) {
        const cut = Math.max(s.text.lastIndexOf(',', end), s.text.lastIndexOf(' ', end));
        if (cut > start + 40) end = cut + 1;
      }
      res.push({ text: s.text.slice(start, end), start: s.start + start, end: s.start + end });
      start = end;
    }
  }
  return res;
}

export function download(filename, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
