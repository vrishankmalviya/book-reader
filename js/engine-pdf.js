// PDF engine built on pdf.js: continuous vertical scrolling, lazy page rendering,
// selectable text, highlights, search, outline and read-aloud.
import { splitSentences, debounce } from './util.js';
import { attachHold, pointInRange } from './hold.js';

const HL_COLORS = { yellow: '#ffd84d', green: '#7fd98a', blue: '#7db8ff', pink: '#ff8fc0' };
const pdfjs = window.pdfjsLib;
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', import.meta.url).href;

export class PdfEngine {
  constructor(container, bookRec, blob, cb) {
    this.el = container;
    this.rec = bookRec;
    this.blob = blob;
    this.cb = cb;
    this.zoom = bookRec.pdfZoom || 1;
    this.pages = [];          // {div, canvasWrap, hl, rendered, renderTask, w, h, textDivs, items}
    this.annotations = [];
    this.textCache = new Map();
    this.current = 1;
    this.tts = null;          // {page, idxs}
  }

  async open(settings) {
    this.settings = settings;
    const data = new Uint8Array(await this.blob.arrayBuffer());
    this.pdf = await pdfjs.getDocument({ data }).promise;
    this.n = this.pdf.numPages;
    const p1 = await this.pdf.getPage(1);
    const v1 = p1.getViewport({ scale: 1 });
    this.baseW = v1.width;

    this.scroll = document.createElement('div');
    this.scroll.className = 'pdf-scroll';
    this.scroll.classList.toggle('hold-on', settings.holdLookup !== false);
    this.el.appendChild(this.scroll);
    for (let i = 1; i <= this.n; i++) {
      const div = document.createElement('div');
      div.className = 'pdf-page';
      div.dataset.page = i;
      div.innerHTML = `<div class="pdf-hl"></div><span class="pnum">${i}</span>`;
      this.scroll.appendChild(div);
      this.pages[i] = { div, hl: div.firstChild, w: v1.width, h: v1.height, rendered: false };
    }
    this._layout();

    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const i = +e.target.dataset.page;
        if (e.isIntersecting) this._renderPage(i);
      }
    }, { root: this.scroll, rootMargin: '150% 0px' });
    this.pages.forEach(p => p && this.io.observe(p.div));

    this.scroll.addEventListener('scroll', debounce(() => this._onScroll(), 80), { passive: true });
    this.scroll.addEventListener('click', (e) => this._onClick(e));
    this._attachPinch();
    this.hold = attachHold(document, this.scroll, {
      root: this.scroll,
      enabled: () => this.settings.holdLookup !== false,
      onStart: (r) => this._lookupSet(r) && this.cb.onLookup?.(this._lookupInfo(r, 'start')),
      onExtend: (r) => this._lookupSet(r) && this.cb.onLookup?.(this._lookupInfo(r, 'extend')),
      onEnd: (r) => this._lookup && this.cb.onLookup?.(this._lookupInfo(r, 'end')),
    });
    this._selHandler = debounce(() => this._onSelection(), 350);
    document.addEventListener('selectionchange', this._selHandler);
    this._resize = debounce(() => this.relayout(), 200);
    window.addEventListener('resize', this._resize);

    const pos = this.rec.position;
    if (pos?.page) await this.goTo(pos);
    else this._onScroll();
  }

  _scale(p) {
    const avail = Math.min(this.scroll.clientWidth - 16, 980);
    let s = avail / this.baseW;
    if (this.settings.pdfFit === 'page') {
      const hs = (this.scroll.clientHeight - 30) / p.h;
      s = Math.min(s, hs);
    }
    return s * this.zoom;
  }

  _layout() {
    for (let i = 1; i <= this.n; i++) {
      const p = this.pages[i];
      const s = this._scale(p);
      p.div.style.width = Math.floor(p.w * s) + 'px';
      p.div.style.height = Math.floor(p.h * s) + 'px';
      p.scale = s;
    }
  }

  relayout() {
    const pos = this._position();
    for (let i = 1; i <= this.n; i++) this._unrender(i);
    this._layout();
    this.goTo(pos);
    this._reobserve();
  }

  // Pages that stay on screen don't get a new visibility event after a re-layout,
  // so observe them afresh: that reports (and redraws) every page near the screen.
  _reobserve() {
    if (!this.io) return;
    this.pages.forEach(p => { if (p) { this.io.unobserve(p.div); this.io.observe(p.div); } });
  }

  // fx, fy: point (relative to the scroll box) that should stay put; default = centre
  setZoom(z, fx, fy) {
    z = Math.max(0.5, Math.min(5, z));
    const sc = this.scroll;
    if (fx == null) { fx = sc.clientWidth / 2; fy = sc.clientHeight / 2; }
    // remember which page and which spot on it is under the focus point
    const x = sc.scrollLeft + fx, y = sc.scrollTop + fy;
    let page = 1;
    for (let i = 1; i <= this.n; i++) { if (this.pages[i].div.offsetTop <= y) page = i; else break; }
    const d = this.pages[page].div;
    const ry = (y - d.offsetTop) / d.offsetHeight, rx = (x - d.offsetLeft) / d.offsetWidth;
    this.zoom = z;
    for (let i = 1; i <= this.n; i++) this._unrender(i);
    this._layout();
    sc.scrollTop = d.offsetTop + ry * d.offsetHeight - fy;
    sc.scrollLeft = d.offsetLeft + rx * d.offsetWidth - fx;
    this._onScroll();
    this._reobserve();
    return this.zoom;
  }

  // Two-finger pinch zooms the PDF itself (instead of the browser stretching the page,
  // which makes it blurry). While pinching the pages are scaled as a quick preview,
  // then they are redrawn sharp at the new size.
  _attachPinch() {
    const sc = this.scroll;
    let pinch = null;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t) => {
      const r = sc.getBoundingClientRect();
      return { x: (t[0].clientX + t[1].clientX) / 2 - r.left, y: (t[0].clientY + t[1].clientY) / 2 - r.top };
    };
    const preview = (f) => {
      for (const c of sc.children) {
        c.style.transformOrigin = `${pinch.m.x + sc.scrollLeft - c.offsetLeft}px ${pinch.m.y + sc.scrollTop - c.offsetTop}px`;
        c.style.transform = f === 1 ? '' : `scale(${f})`;
      }
    };
    sc.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2) return;
      pinch = { d0: dist(e.touches), m: mid(e.touches), f: 1 };
    }, { passive: true });
    sc.addEventListener('touchmove', (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const z = Math.max(0.5, Math.min(5, this.zoom * dist(e.touches) / pinch.d0));
      pinch.f = z / this.zoom;
      preview(pinch.f);
    }, { passive: false });
    const finish = (e) => {
      if (!pinch || e.touches.length >= 2) return;
      const { f, m } = pinch;
      preview(1);
      pinch = null;
      if (Math.abs(f - 1) > 0.02) {
        const z = this.setZoom(this.zoom * f, m.x, m.y);
        this.cb.onZoom?.(z);
      }
    };
    // iPhone/iPad Safari: stop its own page zoom on the PDF (we zoom the PDF ourselves)
    sc.addEventListener('gesturestart', (e) => e.preventDefault());
    sc.addEventListener('touchend', finish);
    sc.addEventListener('touchcancel', finish);
    // trackpad pinch / Ctrl + mouse wheel on computers
    let wheelT = null, wheelF = 1, wheelM = null;
    sc.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      wheelM = { x: e.clientX - r.left, y: e.clientY - r.top };
      wheelF = Math.max(0.5 / this.zoom, Math.min(5 / this.zoom, wheelF * Math.exp(-e.deltaY / 200)));
      pinch = { m: wheelM }; preview(wheelF); pinch = null;
      clearTimeout(wheelT);
      wheelT = setTimeout(() => {
        pinch = { m: wheelM }; preview(1); pinch = null;
        const z = this.setZoom(this.zoom * wheelF, wheelM.x, wheelM.y);
        wheelF = 1;
        this.cb.onZoom?.(z);
      }, 250);
    }, { passive: false });
  }

  async _renderPage(i) {
    const p = this.pages[i];
    if (!p || p.rendered) return;
    p.rendered = true;
    try {
      const page = await this.pdf.getPage(i);
      const v0 = page.getViewport({ scale: 1 });
      if (Math.abs(v0.width - p.w) > 1 || Math.abs(v0.height - p.h) > 1) {
        p.w = v0.width; p.h = v0.height;
        const s = this._scale(p);
        p.div.style.width = Math.floor(p.w * s) + 'px';
        p.div.style.height = Math.floor(p.h * s) + 'px';
        p.scale = s;
      }
      if (!p.rendered) return;
      const viewport = page.getViewport({ scale: p.scale });
      // Render at the screen's real sharpness (phones are 2–3.5×), but keep the canvas under
      // ~16 megapixels, the limit phone browsers allow (above it the page would go blank).
      const MAX_PIXELS = 16e6;
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 4, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height))));
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      const ctx = canvas.getContext('2d');
      p.renderTask = page.render({ canvasContext: ctx, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
      await p.renderTask.promise;
      if (!p.rendered) return;
      p.div.querySelector('canvas')?.remove();
      p.div.prepend(canvas);

      // text layer (for selecting, highlighting and read-aloud)
      const tl = document.createElement('div');
      tl.className = 'textLayer';
      tl.style.setProperty('--scale-factor', viewport.scale);
      const textContent = await this._text(i);
      const textDivs = [];
      const task = pdfjs.renderTextLayer({ textContentSource: textContent.raw, container: tl, viewport, textDivs });
      await task.promise;
      if (!p.rendered) return;
      p.div.querySelector('.textLayer')?.remove();
      p.div.appendChild(tl);
      p.textDivs = textDivs;
      this._drawHighlights(i);
      if (this.tts?.page === i) this._applyTts();
      this._trim(i);
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn('PDF page render failed', i, e);
      p.rendered = false;
    }
  }

  _unrender(i) {
    const p = this.pages[i];
    if (!p) return;
    p.rendered = false;
    try { p.renderTask?.cancel(); } catch {}
    p.div.querySelector('canvas')?.remove();
    p.div.querySelector('.textLayer')?.remove();
    p.textDivs = null;
  }

  // keep memory low on phones: only keep pages near the current one
  _trim(center) {
    for (let i = 1; i <= this.n; i++) if (this.pages[i].rendered && Math.abs(i - center) > 6 && Math.abs(i - this.current) > 6) this._unrender(i);
  }

  async _text(i) {
    if (this.textCache.has(i)) return this.textCache.get(i);
    const page = await this.pdf.getPage(i);
    const raw = await page.getTextContent();
    // Build plain text plus a map from characters to text items (= text layer spans).
    let text = '';
    const items = [];
    for (const it of raw.items) {
      if (!('str' in it)) continue;
      items.push({ start: text.length, end: text.length + it.str.length });
      text += it.str;
      if (it.hasEOL) text += '\n';
      else if (it.str && !/\s$/.test(it.str)) text += ' ';
    }
    const res = { raw, text, items };
    this.textCache.set(i, res);
    if (this.textCache.size > 40) this.textCache.delete(this.textCache.keys().next().value);
    return res;
  }

  _position() {
    const st = this.scroll.scrollTop + this.scroll.clientHeight * 0.3;
    let page = 1;
    for (let i = 1; i <= this.n; i++) { if (this.pages[i].div.offsetTop <= st) page = i; else break; }
    const p = this.pages[page].div;
    const offset = Math.max(0, Math.min(1, (this.scroll.scrollTop - p.offsetTop) / p.offsetHeight));
    return { page, offset };
  }

  _onScroll() {
    const pos = this._position();
    this.current = pos.page;
    const progress = this.n <= 1 ? 1 : (pos.page - 1 + Math.max(0, pos.offset)) / (this.n - 1 || 1);
    this.cb.onRelocate?.({
      position: pos,
      progress: Math.min(1, progress),
      chapter: this._chapterFor(pos.page),
      pageInfo: `${pos.page} / ${this.n}`,
      atEnd: pos.page === this.n,
    });
  }

  _onClick(e) {
    if (this.hold?.wasHold()) return;
    if (this._lookup && pointInRange(this._lookup.range, e.clientX, e.clientY)) { this.cb.onLookupTap?.(); return; }
    if (e.target.closest('.pdf-hl div')) return;
    if (document.getSelection().toString()) return;
    const r = this.scroll.getBoundingClientRect();
    const rel = (e.clientX - r.left) / r.width;
    this.cb.onTap?.(rel < 0.2 ? 'left' : rel > 0.8 ? 'right' : 'center');
  }

  next() { this.scroll.scrollBy({ top: this.scroll.clientHeight * 0.88, behavior: 'smooth' }); }
  prev() { this.scroll.scrollBy({ top: -this.scroll.clientHeight * 0.88, behavior: 'smooth' }); }

  async goTo(target) {
    let page = target.page, offset = target.offset || 0;
    if (target.percent != null) { page = Math.round(target.percent * (this.n - 1)) + 1; offset = 0; }
    if (!page) return;
    page = Math.max(1, Math.min(this.n, page));
    const div = this.pages[page].div;
    this.scroll.scrollTop = div.offsetTop + offset * div.offsetHeight - (offset ? 0 : 8);
    this._onScroll();
  }

  // ----- outline -----
  async getToc() {
    if (this._toc) return this._toc;
    const outline = await this.pdf.getOutline().catch(() => null);
    const resolve = async (items) => {
      const out = [];
      for (const it of items || []) {
        let page = null;
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await this.pdf.getDestination(dest);
          if (Array.isArray(dest)) page = (await this.pdf.getPageIndex(dest[0])) + 1;
        } catch {}
        out.push({ label: it.title, target: page ? { page } : null, page, children: await resolve(it.items) });
      }
      return out;
    };
    this._toc = await resolve(outline);
    this._flat = [];
    const flat = (l) => l.forEach(x => { if (x.page) this._flat.push(x); flat(x.children); });
    flat(this._toc);
    this._flat.sort((a, b) => a.page - b.page);
    return this._toc;
  }

  _chapterFor(page) {
    if (!this._flat) { this.getToc(); return ''; }
    let label = '';
    for (const x of this._flat) { if (x.page <= page) label = x.label; else break; }
    return label;
  }

  // ----- bookmarks -----
  bookmarkOnPage(bookmarks) { return bookmarks.find(b => b.page === this.current) || null; }
  async bookmarkTarget() {
    const t = await this._text(this.current);
    return { page: this.current, text: t.text.replace(/\s+/g, ' ').trim().slice(0, 120), label: `Page ${this.current}` };
  }

  // ----- hold-to-look-up -----
  _rectsOnPage(range, pageDiv) {
    const pr = pageDiv.getBoundingClientRect();
    return [...range.getClientRects()]
      .filter(r => r.width > 1 && r.height > 1 && r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2)
      .map(r => [(r.left - pr.left) / pr.width, (r.top - pr.top) / pr.height, r.width / pr.width, r.height / pr.height].map(v => +v.toFixed(4)));
  }
  _lookupSet(range) {
    const pageDiv = range.startContainer.parentElement?.closest('.pdf-page');
    if (!pageDiv) return false;
    const page = +pageDiv.dataset.page;
    const old = this._lookup?.page;
    this._lookup = { page, range, rects: this._rectsOnPage(range, pageDiv), shown: true };
    if (old && old !== page) this._drawHighlights(old);
    this._drawHighlights(page);
    return true;
  }
  _lookupInfo(range, phase) {
    const first = range.getClientRects()[0] || range.getBoundingClientRect();
    return {
      phase,
      text: range.toString().replace(/\s+/g, ' ').trim(),
      rect: { left: first.left, right: first.right, top: first.top, bottom: first.bottom },
      anchor: { page: this._lookup.page, rects: this._lookup.rects },
      label: `Page ${this._lookup.page}`,
      clear: () => { if (this._lookup) { this._lookup.shown = false; this._drawHighlights(this._lookup.page); } },
    };
  }
  clearLookup() {
    const p = this._lookup?.page;
    this._lookup = null;
    if (p) this._drawHighlights(p);
  }

  // ----- selection & highlights -----
  _onSelection() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const startPage = range.startContainer.parentElement?.closest?.('.pdf-page');
    if (!startPage || !this.scroll.contains(startPage)) return;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) return;
    const page = +startPage.dataset.page;
    const pr = startPage.getBoundingClientRect();
    const rects = [...range.getClientRects()]
      .filter(r => r.width > 1 && r.height > 1 && r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2)
      .map(r => [(r.left - pr.left) / pr.width, (r.top - pr.top) / pr.height, r.width / pr.width, r.height / pr.height].map(v => +v.toFixed(4)));
    if (!rects.length) return;
    const br = range.getBoundingClientRect();
    this.cb.onSelect?.({ text, rect: { left: br.left, right: br.right, top: br.top, bottom: br.bottom }, anchor: { page, rects }, label: `Page ${page}`, clear: () => sel.removeAllRanges() });
  }

  renderAnnotations(list) {
    this.annotations = list.filter(a => a.kind === 'highlight');
    for (let i = 1; i <= this.n; i++) this._drawHighlights(i);
  }
  addAnnotation(a) {
    if (a.kind !== 'highlight') return;
    this.annotations = this.annotations.filter(x => x.id !== a.id).concat(a);
    this._drawHighlights(a.page);
  }
  removeAnnotation(a) {
    this.annotations = this.annotations.filter(x => x.id !== a.id);
    if (a.page) this._drawHighlights(a.page);
  }
  _drawHighlights(i) {
    const p = this.pages[i];
    if (!p) return;
    p.hl.innerHTML = '';
    for (const a of this.annotations.filter(x => x.page === i)) {
      for (const [x, y, w, h] of a.rects || []) {
        const d = document.createElement('div');
        Object.assign(d.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%', background: HL_COLORS[a.color] || HL_COLORS.yellow });
        d.onclick = (e) => {
          e.stopPropagation();
          if (this._lookup && pointInRange(this._lookup.range, e.clientX, e.clientY)) return this.cb.onLookupTap?.();
          this.cb.onAnnotationClick?.(a.id);
        };
        p.hl.appendChild(d);
      }
    }
    if (this._lookup?.page === i && this._lookup.shown) {
      for (const [x, y, w, h] of this._lookup.rects) {
        const d = document.createElement('div');
        d.className = 'lk';
        Object.assign(d.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' });
        p.hl.appendChild(d);
      }
    }
  }

  // ----- search -----
  async search(q, onProgress) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (let i = 1; i <= this.n && out.length < 300; i++) {
      const { text } = await this._text(i);
      const flat = text.replace(/\s+/g, ' ');
      const low = flat.toLowerCase();
      let k = low.indexOf(q);
      while (k !== -1 && out.length < 300) {
        const a = Math.max(0, k - 50), b = Math.min(flat.length, k + q.length + 70);
        out.push({ target: { page: i }, excerpt: (a ? '…' : '') + flat.slice(a, b) + (b < flat.length ? '…' : ''), label: `Page ${i}` });
        k = low.indexOf(q, k + q.length);
      }
      if (i % 10 === 0) onProgress?.(i / this.n, out);
    }
    return out;
  }

  // ----- read aloud -----
  ttsProvider(selection) {
    const self = this;
    let page = selection?.page || this.current;
    let first = true;
    return {
      title: this.rec.title,
      async more() {
        if (!first) page++;
        if (page > self.n) return null;
        const { text, items } = await self._text(page);
        let sentences = splitSentences(text);
        if (first && selection?.text) {
          const needle = selection.text.slice(0, 40);
          const at = text.replace(/\s+/g, ' ').indexOf(needle);
          // map back roughly: find the sentence containing the selected text
          const idx = sentences.findIndex(s => s.text.replace(/\s+/g, ' ').includes(needle.slice(0, 20)));
          if (idx > 0) sentences = sentences.slice(idx);
          else if (at > 0) sentences = sentences.filter(s => s.end > at);
        }
        first = false;
        const pg = page;
        if (!sentences.length) return this.more();
        const list = sentences.map(s => ({
          text: s.text.replace(/\s+/g, ' ').trim(),
          onStart: () => self._ttsMark(pg, items, s),
        }));
        list[list.length - 1].chapterEnd = true;
        return list;
      },
      onEnd: () => self.clearTts(),
    };
  }

  _ttsMark(page, items, s) {
    const idxs = [];
    items.forEach((it, k) => { if (it.end > s.start && it.start < s.end) idxs.push(k); });
    this.clearTts();
    this.tts = { page, idxs };
    if (page !== this.current) this.goTo({ page });
    this._applyTts();
    // keep the sentence on screen
    const p = this.pages[page];
    const span = p?.textDivs?.[idxs[0]];
    if (span) {
      const r = span.getBoundingClientRect(), sr = this.scroll.getBoundingClientRect();
      if (r.top < sr.top + 40 || r.bottom > sr.bottom - 120) this.scroll.scrollBy({ top: r.top - sr.top - sr.height * 0.3, behavior: 'smooth' });
    }
  }
  _applyTts() {
    const p = this.pages[this.tts?.page];
    if (!p?.textDivs) return;
    for (const k of this.tts.idxs) p.textDivs[k]?.classList.add('tts-on');
  }
  clearTts() {
    if (this.tts) {
      const p = this.pages[this.tts.page];
      p?.textDivs?.forEach(d => d.classList.remove('tts-on'));
    }
    this.tts = null;
  }

  applySettings(settings) {
    const refit = settings.pdfFit !== this.settings.pdfFit;
    this.settings = settings;
    this.scroll.classList.toggle('hold-on', settings.holdLookup !== false);
    if (refit) this.relayout();
  }

  destroy() {
    document.removeEventListener('selectionchange', this._selHandler);
    window.removeEventListener('resize', this._resize);
    this.io?.disconnect();
    try { this.pdf?.destroy(); } catch {}
    this.el.innerHTML = '';
  }
}
