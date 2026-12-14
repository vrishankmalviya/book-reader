// Library-level panels: Settings (incl. Google Drive + backup), Reading stats, All notes.
import { $, esc, toast, download, fmtBytes, fmtDuration, fmtDate } from './util.js';
import { icon } from './icons.js';
import { openSheet, closeSheet, closeSheetThen } from './ui.js';
import { getSettings, setSettings, listBooks, listAnnotations, getStats, exportSnapshot, mergeSnapshot } from './store.js';
import { drive } from './drive.js';
import { syncNow, getSyncStatus } from './sync.js';
import { displaySettingsHtml, bindDisplaySettings, notesMarkdown } from './reader.js';
import { applyAppTheme } from './theme.js';
import { lockNow, showSetup } from './lock.js';

// ------------------------------------------------------------ Google Drive
export async function showDrive() {
  const st = getSyncStatus();
  const s = await getSettings();
  let account = '';
  if (drive.hasValidToken) {
    try { const a = await drive.about(); account = `${a.user.displayName} (${a.user.emailAddress})`; } catch {}
  }
  const body = openSheet('Google Drive sync', `
    ${!drive.configured ? `
      <p>To sync with Google Drive, paste your <b>OAuth Client ID</b> below. It's free — the README file explains how to create one in about 5 minutes.</p>` : ''}
    <div class="field"><label for="gd-client">Google OAuth Client ID</label>
      <input type="text" id="gd-client" value="${esc(drive.clientId)}" placeholder="xxxx.apps.googleusercontent.com" autocomplete="off" spellcheck="false"></div>
    ${drive.configured ? `
      <p class="hint">Status: <b>${esc(drive.connected ? (drive.hasValidToken ? 'Connected' : 'Connected – sign-in expired, tap Sync now') : 'Not connected')}</b>
      ${account ? `<br>Account: ${esc(account)}` : ''}
      ${st.at ? `<br>Last: ${esc(st.message || st.state)} at ${new Date(st.at).toLocaleTimeString()}` : ''}</p>
      <div class="btn-row">
        ${drive.connected
          ? `<button class="btn primary" id="gd-sync">${icon('sync')} Sync now</button><button class="btn" id="gd-out">Disconnect</button>`
          : `<button class="btn primary" id="gd-in">${icon('cloud')} Connect Google Drive</button>`}
      </div>
      <label class="check" style="margin-top:12px"><input type="checkbox" id="gd-auto" ${s.autoUpload !== false ? 'checked' : ''}> Upload new books to Drive automatically</label>
      <p class="hint">Books are saved in a folder called <b>${esc(drive.folderName)}</b> in your Drive. Reading progress, bookmarks, highlights and settings are saved in a hidden app file, so every device you sign in on stays in step.<br><br>
      Note: for privacy the app can only see files it uploaded itself, so add books through the app (files you drop into the Drive folder by hand won't show up).</p>` : ''}
  `);
  $('#gd-client').addEventListener('change', (e) => {
    drive.clientId = e.target.value;
    toast('Client ID saved');
    showDrive();
  });
  $('#gd-in')?.addEventListener('click', () => runSync(true));
  $('#gd-sync')?.addEventListener('click', () => runSync(true));
  $('#gd-out')?.addEventListener('click', () => {
    if (!confirm('Disconnect Google Drive on this device? Your files stay in Drive.')) return;
    drive.signOut(); toast('Disconnected'); showDrive();
  });
  $('#gd-auto')?.addEventListener('change', (e) => setSettings({ autoUpload: e.target.checked }));
}

export async function runSync(interactive) {
  try {
    toast('Syncing with Google Drive…', 60000);
    const r = await syncNow({ interactive, onProgress: (b, p) => toast(`Uploading "${b.title}" ${Math.round(p * 100)}%`, 60000) });
    if (r?.skipped === 'not-configured') { showDrive(); return; }
    if (r?.skipped === 'offline') { toast('You are offline'); return; }
    const bits = [];
    if (r?.uploaded) bits.push(`${r.uploaded} uploaded`);
    if (r?.found) bits.push(`${r.found} new from Drive`);
    if (r?.removed) bits.push(`${r.removed} removed`);
    toast('Synced' + (bits.length ? ': ' + bits.join(', ') : ''));
    if ($('#sheet-title').textContent === 'Google Drive sync') showDrive();
  } catch (e) {
    toast(e.message || 'Sync failed', 5000);
  }
}

// ------------------------------------------------------------ Settings
export async function showSettings() {
  const s = await getSettings();
  let storage = '';
  try {
    const est = await navigator.storage.estimate();
    storage = `Using ${fmtBytes(est.usage)} of about ${fmtBytes(est.quota)} available to this app.`;
  } catch {}
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const body = openSheet('Settings', `
    <div class="sheet-section"><h3>Reading</h3>${displaySettingsHtml(s, 'epub')}</div>
    <div class="sheet-section"><h3>PDF</h3><div class="field"><div class="seg" id="ds-fit"><button data-v="width">Fit width</button><button data-v="page">Whole page</button></div></div></div>
    <hr>
    <div class="sheet-section"><h3>Google Drive</h3>
      <p class="hint">${drive.connected ? 'Connected.' : 'Not connected.'} Sync books, progress and notes across your devices.</p>
      <div class="btn-row"><button class="btn" id="st-drive">${icon('cloud')} Drive settings</button></div></div>
    <hr>
    <div class="sheet-section"><h3>Backup</h3>
      <p class="hint">Save your progress, bookmarks, highlights and settings to a file (books themselves are not included).</p>
      <div class="btn-row">
        <button class="btn" id="st-export">${icon('download')} Export backup</button>
        <button class="btn" id="st-import">${icon('upload')} Restore backup</button>
        <input type="file" id="st-file" accept="application/json,.json" hidden>
      </div></div>
    <hr>
    <div class="sheet-section"><h3>Password</h3>
      <p class="hint">The app asks for your password when it opens (unless you chose "Keep me signed in" on this device).</p>
      <div class="btn-row">
        <button class="btn" id="st-lock">🔒 Lock now</button>
        <button class="btn" id="st-pass">🔑 Change password</button>
      </div></div>
    <hr>
    <div class="sheet-section"><h3>Storage</h3><p class="hint">${storage}<br>${persisted ? 'Storage is protected from automatic clean-up.' : 'Tip: install the app (browser menu → Install / Add to Home screen) so the browser keeps your books safely.'}</p></div>
    <p class="hint" style="margin-top:24px">Book Reader · everything stays on your device and your own Google Drive.</p>`);
  bindDisplaySettings(body, (ns) => applyAppTheme(ns.theme));
  $('#st-drive').onclick = showDrive;
  $('#st-lock').onclick = lockNow;
  $('#st-pass').onclick = () => closeSheetThen(() => showSetup({ cancel: () => {} }));
  $('#st-export').onclick = async () => download(`book-reader-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportSnapshot()));
  $('#st-import').onclick = () => $('#st-file').click();
  $('#st-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const n = await mergeSnapshot(JSON.parse(await f.text()));
      toast(`Restored (${n} items updated)`);
      applyAppTheme((await getSettings()).theme);
      closeSheet();
    } catch (err) { toast('Could not restore: ' + err.message); }
  };
}

// ------------------------------------------------------------ Stats
export async function showStats() {
  const stats = await getStats();
  const books = await listBooks();
  const days = stats.days || {};
  const total = Object.values(days).reduce((a, b) => a + b, 0);
  const finished = books.filter(b => b.status === 'finished').length;
  let streak = 0;
  for (let d = new Date(); ; d.setDate(d.getDate() - 1)) {
    const k = d.toISOString().slice(0, 10);
    if (days[k] >= 60) streak++;
    else if (streak || k !== new Date().toISOString().slice(0, 10)) break;
  }
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const k = d.toISOString().slice(0, 10);
    week.push({ label: d.toLocaleDateString(undefined, { weekday: 'short' }), sec: days[k] || 0 });
  }
  const max = Math.max(60, ...week.map(w => w.sec));
  const top = [...books].sort((a, b) => (b.readingTime || 0) - (a.readingTime || 0)).filter(b => b.readingTime).slice(0, 5);
  openSheet('Reading stats', `
    <div class="stats-grid">
      <div class="stat"><b>${fmtDuration(total)}</b><span>total reading</span></div>
      <div class="stat"><b>${streak}</b><span>day streak</span></div>
      <div class="stat"><b>${finished}/${books.length}</b><span>books finished</span></div>
    </div>
    <h3 style="font-size:.95rem;margin:20px 0 0">Last 7 days</h3>
    <div class="week">${week.map(w => `<div><span>${w.sec ? fmtDuration(w.sec) : ''}</span><i style="height:${(w.sec / max) * 80}%"></i>${esc(w.label)}</div>`).join('')}</div>
    ${top.length ? `<h3 style="font-size:.95rem;margin:20px 0 6px">Most read</h3><ul class="list">${top.map(b => `<li><div class="row"><span class="grow">${esc(b.title)}</span><span class="meta">${fmtDuration(b.readingTime)} · ${Math.round((b.progress || 0) * 100)}%</span></div></li>`).join('')}</ul>` : ''}
    <p class="hint">A day counts toward your streak after 1 minute of reading or listening.</p>`);
}

// ------------------------------------------------------------ All notes
export async function showAllNotes({ openBook }) {
  const books = new Map((await listBooks()).map(b => [b.id, b]));
  const anns = (await listAnnotations()).filter(a => a.kind === 'highlight' && books.has(a.bookId));
  const groups = new Map();
  for (const a of anns.sort((x, y) => y.updatedAt - x.updatedAt)) {
    if (!groups.has(a.bookId)) groups.set(a.bookId, []);
    groups.get(a.bookId).push(a);
  }
  const body = openSheet('All highlights & notes', anns.length ? `
    <div class="search-row"><input type="search" id="an-q" placeholder="Search your notes"></div>
    <div id="an-list">${[...groups].map(([id, list]) => `
      <div class="an-book" data-book="${id}">
        <h3 style="font-size:.95rem;margin:16px 0 4px">${esc(books.get(id).title)} <span class="meta">(${list.length})</span></h3>
        <ul class="list">${list.map(a => `<li data-text="${esc((a.text + ' ' + (a.note || '')).toLowerCase())}"><button data-open="${id}">
          <div class="grow"><div class="meta">${esc(a.label || '')} · ${fmtDate(a.createdAt)}</div>
          <div class="quote" style="--hl:${({ yellow: '#ffd84d', green: '#7fd98a', blue: '#7db8ff', pink: '#ff8fc0' })[a.color] || '#ffd84d'}">${esc(a.text)}</div>
          ${a.note ? `<div class="note-text">${esc(a.note)}</div>` : ''}</div></button></li>`).join('')}</ul>
      </div>`).join('')}</div>
    <div class="btn-row"><button class="btn" id="an-export">${icon('download')} Export all (Markdown)</button></div>`
    : `<p class="hint">No highlights yet. While reading, select text to highlight it or add a note.</p>`);
  $('#an-q')?.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    body.querySelectorAll('[data-text]').forEach(li => li.classList.toggle('hidden', !li.dataset.text.includes(q)));
    body.querySelectorAll('.an-book').forEach(g => g.classList.toggle('hidden', !g.querySelector('li:not(.hidden)')));
  });
  body.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) closeSheetThen(() => openBook(o.dataset.open));
  });
  $('#an-export')?.addEventListener('click', () => {
    const md = [...groups].map(([id, list]) => notesMarkdown(books.get(id), [...list].sort((a, b) => (a.progress ?? 0) - (b.progress ?? 0)))).join('\n---\n\n');
    download('my-book-notes.md', md, 'text/markdown');
  });
}
