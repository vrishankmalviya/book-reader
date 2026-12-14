// Password lock: the app shows a password screen before anything else.
//
// The password itself is never stored anywhere – not on GitHub and not on the device.
// js/config.js only holds a one-way "fingerprint" of it (PBKDF2-SHA256 with a random salt and
// 310,000 rounds), which can check a typed password but can't be turned back into the password.
//
// Limits (true for any password on a free static website): it keeps out ordinary visitors,
// but the app's code is public, so it is not a vault. Use a long password that you don't use
// anywhere else. Your books, notes and progress live on your own devices / Google Drive, not on GitHub.

const ROUNDS = 310000;
const REMEMBER_KEY = 'book-reader-unlocked';
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function derive(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256);
}

export async function makeHash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${ROUNDS}$${b64(salt)}$${b64(await derive(password, salt, ROUNDS))}`;
}

async function checkPassword(password, stored) {
  const [kind, rounds, salt, hash] = stored.split('$');
  if (kind !== 'pbkdf2-sha256' || !hash) return false;
  const got = new Uint8Array(await derive(password, unb64(salt), +rounds));
  const want = unb64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

const configuredHash = () => (window.BOOK_READER_CONFIG?.passwordHash || '').trim();

// Read passwordHash straight from the website, skipping every cache, so a password you just
// set (or changed) on GitHub works right away. Returns null when offline / not reachable.
async function freshHash() {
  if (!navigator.onLine) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch('js/config.js?fresh=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const m = (await res.text()).match(/passwordHash\s*:\s*['"]([^'"]*)['"]/);
    return m ? m[1].trim() : '';
  } catch { return null; }
}

function screen(html) {
  let el = document.getElementById('lock');
  if (!el) {
    el = document.createElement('div');
    el.id = 'lock';
    document.body.appendChild(el);
  }
  el.innerHTML = `<div class="lock-card">${html}</div>`;
  return el;
}

function unlocked() {
  document.getElementById('lock')?.remove();
  document.documentElement.classList.remove('locked');
}

// Lock this device again (password needed next time the app opens).
export function lockNow() {
  localStorage.removeItem(REMEMBER_KEY);
  location.reload();
}

// Resolves once the right password has been typed (or straight away if this device is remembered).
export async function requireUnlock() {
  let stored = configuredHash();
  if (localStorage.getItem(REMEMBER_KEY) && localStorage.getItem(REMEMBER_KEY) === stored) {
    unlocked();
    // password changed on GitHub since? then lock again next time
    freshHash().then(h => { if (h && h !== stored) localStorage.removeItem(REMEMBER_KEY); });
    return;
  }
  const fresh = await freshHash();
  if (fresh !== null) stored = fresh;
  if (!stored) return new Promise(() => showSetup());               // no password set up yet: the app stays closed
  if (localStorage.getItem(REMEMBER_KEY) === stored) { unlocked(); return; }

  return new Promise((resolve) => {
    const el = screen(`
      <div class="lock-icon">🔒</div>
      <h1>Book Reader</h1>
      <form id="lock-form" autocomplete="on">
        <input type="text" name="username" value="Book Reader" autocomplete="username" hidden>
        <input type="password" id="lock-pass" placeholder="Password" autocomplete="current-password" required autofocus>
        <label class="lock-check"><input type="checkbox" id="lock-remember" checked> Keep me signed in on this device</label>
        <button class="btn primary" type="submit">Unlock</button>
        <p class="lock-msg" id="lock-msg" role="alert"></p>
      </form>`);
    const form = el.querySelector('#lock-form');
    const msg = el.querySelector('#lock-msg');
    let fails = 0;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true; msg.textContent = 'Checking…';
      const ok = await checkPassword(el.querySelector('#lock-pass').value, stored).catch(() => false);
      if (ok) {
        if (el.querySelector('#lock-remember').checked) localStorage.setItem(REMEMBER_KEY, stored);
        unlocked();
        resolve();
        return;
      }
      fails++;
      msg.textContent = 'Wrong password';
      el.querySelector('#lock-pass').select();
      // slow down guessing a little more after each wrong try
      setTimeout(() => { btn.disabled = false; }, Math.min(10000, 600 * fails));
    });
  });
}

// Make the line for js/config.js. Used on first start and from Settings → Change password.
export function showSetup({ cancel } = {}) {
  const el = screen(`
    <div class="lock-icon">🔑</div>
    <h1>${cancel ? 'Change password' : 'Set up your password'}</h1>
    <p class="lock-text">${cancel ? '' : 'This app is locked until you set a password. '}Choose a password below. The app turns it into a scrambled code for you to put in <b>js/config.js</b> on GitHub. The password itself is never saved anywhere.</p>
    <form id="setup-form">
      <input type="text" name="username" value="Book Reader" autocomplete="username" hidden>
      <input type="password" id="setup-1" placeholder="New password (at least 10 characters)" autocomplete="new-password" minlength="10" required>
      <input type="password" id="setup-2" placeholder="Type it again" autocomplete="new-password" required>
      <button class="btn primary" type="submit">Create code</button>
      ${cancel ? '<button class="btn" type="button" id="setup-cancel">Cancel</button>' : ''}
      <p class="lock-msg" id="setup-msg" role="alert"></p>
    </form>
    <div id="setup-out" hidden>
      <p class="lock-text"><b>Last step:</b> on GitHub, open <b>js/config.js</b>, tap the ✏️ pencil (Edit), and replace the line that starts with <code>passwordHash:</code> with this line:</p>
      <textarea id="setup-line" readonly rows="4"></textarea>
      <button class="btn" type="button" id="setup-copy">Copy line</button>
      <p class="lock-text">Then tap <b>Commit changes</b>, wait 1–2 minutes and tap the button below.</p>
    </div>
    ${cancel ? '' : `<button class="btn" type="button" id="setup-check" style="margin-top:12px;width:100%">I've saved it on GitHub – check again</button>
    <p class="lock-msg" id="check-msg"></p>`}`);
  el.querySelector('#setup-check')?.addEventListener('click', async () => {
    const m = el.querySelector('#check-msg');
    m.textContent = 'Checking…';
    const h = await freshHash();
    if (h) { m.textContent = ''; location.reload(); }
    else m.textContent = h === null ? "Couldn't reach the website. Check your internet and try again."
      : "GitHub isn't showing the new code yet. Make sure you tapped Commit changes, wait a minute and try again.";
  });
  el.querySelector('#setup-cancel')?.addEventListener('click', () => { el.remove(); cancel(); });
  el.querySelector('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = el.querySelector('#setup-1').value, b = el.querySelector('#setup-2').value;
    const msg = el.querySelector('#setup-msg');
    if (a.length < 10) { msg.textContent = 'Please use at least 10 characters.'; return; }
    if (a !== b) { msg.textContent = "The two passwords don't match."; return; }
    msg.textContent = 'Working…';
    const line = `  passwordHash: '${await makeHash(a)}',`;
    msg.textContent = '';
    el.querySelector('#setup-form').hidden = true;
    el.querySelector('#setup-out').hidden = false;
    el.querySelector('#setup-line').value = line;
    el.querySelector('#setup-copy').onclick = async () => {
      const ta = el.querySelector('#setup-line');
      try { await navigator.clipboard.writeText(line); } catch { ta.select(); document.execCommand('copy'); }
      el.querySelector('#setup-copy').textContent = 'Copied ✓';
    };
  });
}
