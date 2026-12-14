// EPUB engine built on epub.js. The reader UI talks to it through a small common interface
// (shared with the PDF engine): open, next, prev, goTo, getToc, search, annotations, read-aloud.
import { db } from './db.js';
import { splitSentences } from './util.js';
import { attachHold, pointInRange, TOUCH_NOSELECT_CSS } from './hold.js';

const HL_COLORS = { yellow: '#ffd84d', green: '#7fd98a', blue: '#7db8ff', pink: '#ff8fc0' };
const THEMES = {
  light: { bg: '#ffffff', fg: '#1d1b22', link: '#5b47a8' },
  sepia: { bg: '#f4ecd8', fg: '#3b2f22', link: '#8a5a2b' },
  dark: { bg: '#1c1b21', fg: '#d9d6e0', link: '#a594f0' },
  black: { bg: '#000000', fg: '#c8c8c8', link: '#a594f0' },
};

export class EpubEngine {
  constructor(container, bookRec, blob, cb) {
    this.el = container;
    this.rec = bookRec;
    this.blob = blob;
    this.cb = cb;
    this.marks = new Map();   // annotation id -> cfi
    this.ttsCfi = null;
    this.location = null;
    this.themeN = 0;
  }

  async open(settings) {
    this.settings = settings;
    const buf = await this.blob.arrayBuffer();
    this.book = window.ePub(buf);
    await this.book.ready;
    this.toc = this.book.navigation?.toc || [];
    await this._render(this.rec.position);
    this._locations(); // generate page locations in the background (for % progress)
  }

  async _render(position) {
    const s = this.settings;
    const scrolled = s.flow === 'scrolled';
    this.rendition = this.book.renderTo(this.el, {
      width: '100%', height: '100%',
      flow: scrolled ? 'scrolled-doc' : 'paginated',
      manager: scrolled ? 'continuous' : 'default',
      spread: 'auto', minSpreadWidth: 900,
      allowScriptedContent: false,
    });
    const r = this.rendition;
    this._applyTheme();
    r.hooks.content.register((contents) => this._hookContents(contents));
    r.on('relocated', (loc) => this._relocated(loc));
    r.on('selected', (cfiRange, contents) => this._selected(cfiRange, contents));
    r.on('keydown', (e) => this.cb.onKey?.(e));
    r.on('resized', () => { clearTimeout(this._redrawT); this._redrawT = setTimeout(() => this._redrawAll(), 300); });
    try {
      await r.display(position || undefined);
    } catch {
      await r.display(); // saved position invalid -> start of book
    }
    // re-draw highlights after a re-render (e.g. switching page / scroll mode)
    if (this._annCache) for (const a of this._annCache.values()) if (a.kind === 'highlight' && !a.deleted) this._drawAnnotation(a);
  }

  _hookContents(contents) {
    const doc = contents.document;
    const frame = contents.window.frameElement;
    const st0 = doc.createElement('style');
    st0.textContent = TOUCH_NOSELECT_CSS;
    doc.head.appendChild(st0);
    doc.documentElement.classList.toggle('hold-on', this.settings.holdLookup !== false);
    const info = (r, phase) => this._lookupInfo(contents, r, phase);
    const hold = attachHold(doc, doc, {
      enabled: () => this.settings.holdLookup !== false,
      onStart: (r) => { this._lookupSet(contents, r); this.cb.onLookup?.(info(r, 'start')); },
      onExtend: (r) => { this._lookupSet(contents, r); this.cb.onLookup?.(info(r, 'extend')); },
      onEnd: (r) => this.cb.onLookup?.(info(r, 'end')),
    });
    let sx = 0, sy = 0, st = 0;
    doc.addEventListener('touchstart', (e) => { const t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }, { passive: true });
    doc.addEventListener('touchend', (e) => {
      if (this.settings.flow === 'scrolled' || hold.wasHold()) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Date.now() - st < 600 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (!doc.getSelection().toString()) dx < 0 ? this.next() : this.prev();
      }
    }, { passive: true });
    doc.addEventListener('click', (e) => {
      if (hold.wasHold()) return;
      if (this._lookup?.contents === contents && pointInRange(this._lookup.range, e.clientX, e.clientY)) {
        this.cb.onLookupTap?.();
        return;
      }
      if (e.target.closest('a[href]')) return;
      if (doc.getSelection().toString()) return;
      const fr = frame.getBoundingClientRect();
      const x = fr.left + e.clientX;
      const vr = this.el.getBoundingClientRect();
      const rel = (x - vr.left) / vr.width;
      this.cb.onTap?.(this.settings.flow === 'scrolled' ? 'center' : rel < 0.28 ? 'left' : rel > 0.72 ? 'right' : 'center');
    });
  }

  _themeRules() {
    const s = this.settings;
    const t = THEMES[s.theme] || THEMES.light;
    const rules = {
      'html, body': { background: `${t.bg} !important`, color: `${t.fg} !important` },
      'body': { 'line-height': `${s.lineHeight} !important`, '-webkit-tap-highlight-color': 'transparent' },
      'p, li, blockquote, dd, dt, div, span, td': { 'line-height': `${s.lineHeight} !important`, color: 'inherit !important' },
      'h1, h2, h3, h4, h5, h6': { color: 'inherit !important' },
      'a, a:link, a:visited': { color: `${t.link} !important` },
      '::selection': { background: 'rgba(91,71,168,.32)' },
      'img, svg, image': { 'max-width': '100%', 'max-height': '95vh', 'object-fit': 'contain' },
    };
    if (s.fontFamily && s.fontFamily !== 'publisher') {
      rules['body, p, li, blockquote, div, span, td, h1, h2, h3, h4, h5, h6'] = { 'font-family': `${s.fontFamily} !important` };
    }
    if (s.justify) rules['p'] = { 'text-align': 'justify !important', hyphens: 'auto', '-webkit-hyphens': 'auto' };
    if (s.theme === 'dark' || s.theme === 'black') rules['img'] = { filter: 'brightness(.85)' };
    return rules;
  }

  _applyTheme() {
    const r = this.rendition;
    const name = 'user' + (++this.themeN); // a fresh name forces epub.js to re-inject the rules
    r.themes.register(name, this._themeRules());
    r.themes.select(name);
    r.themes.fontSize(`${this.settings.fontSize}%`);
  }

  async applySettings(settings) {
    const flowChanged = settings.flow !== this.settings.flow;
    this.settings = settings;
    if (flowChanged) {
      const pos = this.location?.start?.cfi;
      this.marks.clear();
      this.rendition.destroy();
      this.el.innerHTML = '';
      await this._render(pos);
      return;
    }
    this._applyTheme();
    for (const c of this.rendition.getContents?.() || []) c.document?.documentElement.classList.toggle('hold-on', settings.holdLookup !== false);
    // text reflows after a style change, so re-place highlight boxes
    clearTimeout(this._redrawT);
    this._redrawT = setTimeout(() => this._redrawAll(), 350);
  }

  _redrawAll() {
    if (this._annCache) for (const a of this._annCache.values()) if (a.kind === 'highlight' && !a.deleted) this._drawAnnotation(a);
    if (this.ttsCfi) {
      const cfi = this.ttsCfi;
      try { this.rendition.annotations.remove(cfi, 'highlight'); } catch {}
      try { this.rendition.annotations.highlight(cfi, {}, null, 'tts', { fill: '#5bc878', 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply' }); } catch {}
    }
  }

  async _locations() {
    const key = 'locations:' + this.rec.id;
    const cached = await db.getMeta(key);
    if (cached) {
      this.book.locations.load(cached);
    } else {
      await new Promise(r => setTimeout(r, 400));
      await this.book.locations.generate(1200);
      await db.setMeta(key, this.book.locations.save());
    }
    this.locationsReady = true;
    if (this.location) this._relocated(this.rendition.currentLocation() || this.location);
  }

  _relocated(loc) {
    if (!loc?.start) return;
    this.location = loc;
    const cfi = loc.start.cfi;
    let progress = null;
    if (this.locationsReady) progress = this.book.locations.percentageFromCfi(cfi);
    const href = loc.start.href;
    const chapter = this.chapterLabel(href);
    const d = loc.start.displayed || {};
    let pageInfo = '';
    if (this.locationsReady && progress != null) pageInfo = `${Math.round(progress * 100)}%`;
    if (d.total && this.settings.flow !== 'scrolled') {
      const left = d.total - d.page;
      pageInfo = (pageInfo ? pageInfo + ' · ' : '') + (left > 0 ? `${left} pg left in ch.` : 'last pg of ch.');
    }
    this.cb.onRelocate?.({ position: cfi, progress, chapter, pageInfo, atEnd: !!loc.atEnd });
  }

  chapterLabel(href) {
    if (!href) return '';
    const clean = (h) => (h || '').split('#')[0].replace(/^(\.\.\/)+/, '');
    const target = clean(href);
    let found = '';
    const walk = (items) => {
      for (const it of items) {
        const h = clean(it.href);
        if (h && (h === target || target.endsWith('/' + h) || h.endsWith('/' + target) || h.endsWith(target))) { if (!found) found = it.label.trim(); }
        if (it.subitems?.length) walk(it.subitems);
      }
    };
    walk(this.toc);
    return found;
  }

  next() { return this.rendition?.next(); }
  prev() { return this.rendition?.prev(); }

  async goTo(target) {
    if (target.cfi) return this.rendition.display(target.cfi);
    if (target.href) return this.rendition.display(target.href);
    if (target.percent != null) {
      if (!this.locationsReady) return;
      return this.rendition.display(this.book.locations.cfiFromPercentage(target.percent));
    }
  }

  getToc() {
    const map = (items) => items.map(it => ({ label: it.label.trim(), target: { href: it.href }, children: map(it.subitems || []) }));
    return map(this.toc);
  }

  // Is any bookmark on the page currently shown?
  bookmarkOnPage(bookmarks) {
    if (!this.location) return null;
    const CFI = window.ePub.CFI;
    const cmp = new CFI();
    const { start, end } = this.location;
    return bookmarks.find(b => {
      try { return cmp.compare(b.cfi, start.cfi) >= 0 && cmp.compare(b.cfi, end.cfi) <= 0; } catch { return false; }
    }) || null;
  }

  async bookmarkTarget() {
    const cfi = this.location?.start?.cfi;
    let text = '';
    try { text = (await this.book.getRange(cfi))?.startContainer?.textContent?.trim().slice(0, 120) || ''; } catch {}
    return { cfi, text, label: this.chapterLabel(this.location?.start?.href) };
  }

  // ----- hold-to-look-up -----
  _lookupSet(contents, range) {
    this._lookupUnmark();
    let cfi = null;
    try { cfi = contents.cfiFromRange(range); } catch {}
    this._lookup = { contents, range, cfi };
    if (cfi) try { this.rendition.annotations.highlight(cfi, {}, null, 'lookup', { fill: '#7db8ff', 'fill-opacity': '0.45', 'mix-blend-mode': 'multiply' }); } catch {}
  }
  _lookupUnmark() {
    if (this._lookup?.cfi && !this._lookup.unmarked) {
      try { this.rendition.annotations.remove(this._lookup.cfi, 'highlight'); } catch {}
      // same text may also carry one of your highlights – put it back
      for (const a of this._annCache?.values() || []) if (a.cfi === this._lookup.cfi && !a.deleted) this._drawAnnotation(a);
    }
    if (this._lookup) this._lookup.unmarked = true;
  }
  clearLookup() { this._lookupUnmark(); this._lookup = null; }
  _viewRect(contents, b) {
    const fr = contents.window.frameElement.getBoundingClientRect();
    return { left: fr.left + b.left, right: fr.left + b.right, top: fr.top + b.top, bottom: fr.top + b.bottom };
  }
  _lookupInfo(contents, range, phase) {
    return {
      phase,
      text: range.toString().replace(/\s+/g, ' ').trim(),
      rect: this._viewRect(contents, range.getClientRects()[0] || range.getBoundingClientRect()),
      anchor: { cfi: this._lookup?.cfi },
      label: this.chapterLabel(this.location?.start?.href),
      clear: () => this._lookupUnmark(),
    };
  }

  // ----- selection + highlights -----
  _selected(cfiRange, contents) {
    const selText = contents.window.getSelection()?.toString().trim();
    Promise.resolve(selText || this.book.getRange(cfiRange).then(r => r?.toString().trim())).then(text => {
      if (!text) return;
      let rect = null;
      try { rect = this._viewRect(contents, contents.window.getSelection().getRangeAt(0).getBoundingClientRect()); } catch {}
      this.cb.onSelect?.({
        text, rect,
        anchor: { cfi: cfiRange },
        label: this.chapterLabel(this.location?.start?.href),
        clear: () => contents.window.getSelection().removeAllRanges(),
      });
    });
  }

  renderAnnotations(list) {
    this._annCache = new Map(list.map(a => [a.id, a]));
    for (const a of list) if (a.kind === 'highlight') this._drawAnnotation(a);
  }

  _drawAnnotation(a) {
    if (!a?.cfi) return;
    this._annCache = this._annCache || new Map();
    this._annCache.set(a.id, a);
    this.removeAnnotation(a);
    const color = HL_COLORS[a.color] || HL_COLORS.yellow;
    this.rendition.annotations.highlight(a.cfi, { id: a.id }, () => this.cb.onAnnotationClick?.(a.id), 'hl',
      { fill: color, 'fill-opacity': '0.4', 'mix-blend-mode': 'multiply' });
    this.marks.set(a.id, a.cfi);
  }
  addAnnotation(a) { if (a.kind === 'highlight') this._drawAnnotation(a); }
  removeAnnotation(a, forget = false) {
    if (forget) this._annCache?.delete(a.id);
    const cfi = this.marks.get(a.id);
    if (cfi) { try { this.rendition.annotations.remove(cfi, 'highlight'); } catch {} this.marks.delete(a.id); }
  }

  // ----- search -----
  async search(q, onProgress) {
    q = q.trim();
    if (!q) return [];
    const results = [];
    const items = this.book.spine.spineItems;
    for (let i = 0; i < items.length && results.length < 300; i++) {
      const item = items[i];
      try {
        await item.load(this.book.load.bind(this.book));
        const found = item.find(q) || [];
        const label = this.chapterLabel(item.href);
        for (const f of found) results.push({ target: { cfi: f.cfi }, excerpt: f.excerpt, label });
      } catch {}
      finally { try { item.unload(); } catch {} }
      onProgress?.(i / items.length, results);
    }
    return results;
  }

  // ----- read aloud -----
  // Build sentence list (with DOM ranges) for one rendered chapter.
  _sentencesFor(contents) {
    const doc = contents.document;
    const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|TD|TH|DD|DT|PRE|SECTION|ARTICLE|FIGCAPTION|TR|BR)$/;
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || /^(SCRIPT|STYLE|RT|RP)$/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
        return n.nodeValue.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    const blockOf = (n) => { let e = n.parentElement; while (e && !BLOCK.test(e.tagName) && e !== doc.body) e = e.parentElement; return e; };
    let text = '';
    const map = []; // {node, start} in text
    let lastBlock = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const b = blockOf(n);
      if (lastBlock && b !== lastBlock) text += '\n';
      lastBlock = b;
      map.push({ node: n, start: text.length });
      text += n.nodeValue;
    }
    const locate = (pos) => {
      let lo = 0, hi = map.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (map[mid].start <= pos) lo = mid; else hi = mid - 1; }
      const m = map[lo];
      return { node: m.node, offset: Math.max(0, Math.min(m.node.nodeValue.length, pos - m.start)) };
    };
    const out = [];
    for (const s of splitSentences(text)) {
      const lead = s.text.length - s.text.trimStart().length;
      const trail = s.text.length - s.text.trimEnd().length;
      const a = locate(s.start + lead), b = locate(s.end - trail);
      const range = doc.createRange();
      try { range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset); } catch { continue; }
      out.push({ text: s.text.replace(/\s+/g, ' ').trim(), range });
    }
    return out;
  }

  _contentsFor(index) {
    return this.rendition.getContents().find(c => c.sectionIndex === index) || this.rendition.getContents()[0];
  }

  ttsProvider(fromSelectionCfi) {
    const self = this;
    let sectionIndex = null;
    let first = true;
    return {
      title: this.rec.title,
      async more() {
        let contents, startRange = null;
        if (first) {
          first = false;
          sectionIndex = self.location.start.index;
          contents = self._contentsFor(sectionIndex);
          const cfi = fromSelectionCfi || self.location.start.cfi;
          try { startRange = contents.range(cfi); } catch {}
        } else {
          // move to the next chapter in reading order
          let next = self.book.spine.get(sectionIndex + 1);
          while (next && next.linear === false) next = self.book.spine.get(next.index + 1);
          if (!next) return null;
          sectionIndex = next.index;
          await self.rendition.display(next.href);
          contents = self._contentsFor(sectionIndex);
        }
        if (!contents) return null;
        let sentences = self._sentencesFor(contents);
        if (startRange) {
          const i = sentences.findIndex(s => {
            try { return startRange.comparePoint(s.range.endContainer, s.range.endOffset) > 0; } catch { return false; }
          });
          if (i > 0) sentences = sentences.slice(i);
        }
        if (!sentences.length) return this.more();
        const items = sentences.map(s => ({
          text: s.text,
          onStart: () => self._ttsMark(contents, s.range),
        }));
        items[items.length - 1].chapterEnd = true;
        return items;
      },
      onEnd: () => self.clearTts(),
    };
  }

  _ttsMark(contents, range) {
    this.clearTts();
    let cfi;
    try { cfi = contents.cfiFromRange(range); } catch { return; }
    this.ttsCfi = cfi;
    try {
      this.rendition.annotations.highlight(cfi, {}, null, 'tts', { fill: '#5bc878', 'fill-opacity': '0.35', 'mix-blend-mode': 'multiply' });
    } catch {}
    // turn the page if the sentence is not on screen
    const rect = range.getClientRects()[0];
    if (!rect) return;
    const fr = contents.window.frameElement.getBoundingClientRect();
    const vr = this.el.getBoundingClientRect();
    const x = fr.left + rect.left, y = fr.top + rect.top;
    if (x < vr.left - 2 || x > vr.right - 4 || y < vr.top - 2 || y > vr.bottom - 10) this.rendition.display(cfi);
  }

  clearTts() {
    if (this.ttsCfi) { try { this.rendition.annotations.remove(this.ttsCfi, 'highlight'); } catch {} this.ttsCfi = null; }
  }

  destroy() {
    try { this.rendition?.destroy(); } catch {}
    try { this.book?.destroy(); } catch {}
    this.el.innerHTML = '';
  }
}
