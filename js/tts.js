// Read-aloud using the browser's built-in voices (free, works offline with device voices).
// The reader gives us sentences in batches; we speak one at a time so we can highlight it.

export class Speaker extends EventTarget {
  constructor() {
    super();
    this.supported = 'speechSynthesis' in window;
    this.queue = [];
    this.index = 0;
    this.state = 'stopped'; // stopped | playing | paused
    this.rate = 1;
    this.pitch = 1;
    this.voiceURI = '';
    this.provider = null;
    this.sleepAt = 0;
    this.sleepTimer = null;
    this._utter = null;
    this._token = 0;
    if (this.supported) {
      this._loadVoices();
      speechSynthesis.addEventListener?.('voiceschanged', () => this._loadVoices());
    }
  }

  _loadVoices() {
    this.voices = speechSynthesis.getVoices().slice().sort((a, b) =>
      (b.default - a.default) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
    this.dispatchEvent(new Event('voices'));
  }

  get voice() {
    return (this.voices || []).find(v => v.voiceURI === this.voiceURI) || null;
  }

  // provider: { more(): Promise<Array<{text, onStart?}>|null>, title, onEnd? }
  async start(provider, firstBatch) {
    if (!this.supported) throw new Error('Read-aloud is not supported in this browser');
    this.stop(true);
    this.provider = provider;
    this.queue = firstBatch || (await provider.more()) || [];
    this.index = 0;
    this._setState('playing');
    this._mediaSession();
    this._speak();
  }

  async _speak() {
    const token = ++this._token;
    if (this.state !== 'playing') return;
    while (this.index >= this.queue.length) {
      const more = this.provider ? await this.provider.more() : null;
      if (token !== this._token || this.state !== 'playing') return;
      if (!more) { this.stop(); this.provider?.onEnd?.(); return; }
      this.queue = more;
      this.index = 0;
    }
    const item = this.queue[this.index];
    if (!item.text.trim()) { this.index++; return this._speak(); }
    const u = new SpeechSynthesisUtterance(item.text);
    u.rate = this.rate;
    u.pitch = this.pitch;
    const v = this.voice;
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onstart = () => { if (token === this._token) item.onStart?.(); };
    u.onend = () => {
      if (token !== this._token || this.state !== 'playing') return;
      this.index++;
      if (this.sleepAt === -1 && item.chapterEnd) { this.stop(); return; }
      this._speak();
    };
    u.onerror = (e) => {
      if (token !== this._token) return;
      if (e.error === 'interrupted' || e.error === 'canceled') return;
      this.index++;
      this._speak();
    };
    this._utter = u; // keep a reference, some browsers drop the end event otherwise
    speechSynthesis.speak(u);
  }

  // Pausing is done by cancelling and re-speaking the current sentence later;
  // speechSynthesis.pause() is unreliable on Android.
  pause() {
    if (this.state !== 'playing') return;
    this._token++;
    speechSynthesis.cancel();
    this._setState('paused');
  }
  resume() {
    if (this.state !== 'paused') return;
    this._setState('playing');
    this._speak();
  }
  toggle() { this.state === 'playing' ? this.pause() : this.resume(); }

  stop(silent = false) {
    this._token++;
    if (this.supported) speechSynthesis.cancel();
    this.queue = [];
    this.index = 0;
    this.provider = null;
    this.setSleep(0);
    if (!silent || this.state !== 'stopped') this._setState('stopped');
  }

  skip(delta) {
    if (this.state === 'stopped') return;
    this.index = Math.max(0, Math.min(this.queue.length, this.index + delta));
    this._restart();
  }

  setRate(r) { this.rate = r; this._restart(); }
  setPitch(p) { this.pitch = p; this._restart(); }
  setVoice(uri) { this.voiceURI = uri; this._restart(); }

  _restart() {
    if (this.state !== 'playing') return;
    this._token++;
    speechSynthesis.cancel();
    setTimeout(() => this._speak(), 60);
  }

  // minutes > 0: stop after that long. -1: stop at end of chapter. 0: off.
  setSleep(minutes) {
    clearTimeout(this.sleepTimer);
    this.sleepAt = 0;
    if (minutes > 0) {
      this.sleepAt = Date.now() + minutes * 60000;
      this.sleepTimer = setTimeout(() => this.pause(), minutes * 60000);
    } else if (minutes === -1) {
      this.sleepAt = -1;
    }
    this.dispatchEvent(new Event('sleep'));
  }

  _setState(s) {
    this.state = s;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = s === 'playing' ? 'playing' : s === 'paused' ? 'paused' : 'none';
    this.dispatchEvent(new Event('state'));
  }

  _mediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: this.provider?.title || 'Reading aloud', artist: 'Book Reader' });
      navigator.mediaSession.setActionHandler('play', () => this.resume());
      navigator.mediaSession.setActionHandler('pause', () => this.pause());
      navigator.mediaSession.setActionHandler('stop', () => this.stop());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.skip(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => this.skip(-1));
    } catch {}
  }
}

export const speaker = new Speaker();
