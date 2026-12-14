// "Hold on a word" gesture, shared by the EPUB and PDF engines.
// Hold ~0.45s on a word to pick it; keep holding and slide to pick several words.
// Works with touch and with a mouse (press and hold the button).

const HOLD_MS = 450;
const MOVE_TOL = 10;

let segmenter = null;
try { segmenter = new Intl.Segmenter(undefined, { granularity: 'word' }); } catch {}

// Text node + offset under a screen point (coordinates of the given document).
function caretAt(doc, x, y, root) {
  let node = null, offset = 0;
  if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; offset = r.startOffset; }
  } else if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; offset = p.offset; }
  }
  if (node?.nodeType === 3 && (!root || root.contains(node))) return { node, offset };
  // Fallback: find a text element under the point and measure its characters.
  for (const el of doc.elementsFromPoint(x, y)) {
    if (root && !root.contains(el)) continue;
    const tn = [...el.childNodes].find(n => n.nodeType === 3 && n.nodeValue.trim());
    if (!tn) continue;
    const r = doc.createRange();
    for (let i = 0; i < tn.nodeValue.length; i++) {
      r.setStart(tn, i); r.setEnd(tn, i + 1);
      const b = r.getBoundingClientRect();
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return { node: tn, offset: i };
    }
  }
  return null;
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}'’\-]/u;

// Range covering the whole word at a point, or null if not on a word.
export function wordRangeAt(doc, x, y, root) {
  const c = caretAt(doc, x, y, root);
  if (!c) return null;
  const text = c.node.nodeValue;
  let start = -1, end = -1;
  if (segmenter) {
    for (const seg of segmenter.segment(text)) {
      const s = seg.index, e = s + seg.segment.length;
      if (c.offset >= s && c.offset < e || (c.offset === e && c.offset === text.length)) {
        if (seg.isWordLike) { start = s; end = e; }
        break;
      }
    }
  } else {
    let s = c.offset, e = c.offset;
    while (s > 0 && WORD_CHAR.test(text[s - 1])) s--;
    while (e < text.length && WORD_CHAR.test(text[e])) e++;
    if (e > s) { start = s; end = e; }
  }
  if (start < 0) return null;
  const r = doc.createRange();
  r.setStart(c.node, start);
  r.setEnd(c.node, end);
  // make sure the finger is really on the word (not just near the end of a line)
  const b = r.getBoundingClientRect();
  if (x < b.left - 6 || x > b.right + 6 || y < b.top - 6 || y > b.bottom + 6) return null;
  return r;
}

// Range from the first word to the last word (in either order).
export function spanRanges(a, b) {
  const r = a.cloneRange();
  if (b.compareBoundaryPoints(Range.START_TO_START, a) < 0) { r.setStart(b.startContainer, b.startOffset); r.setEnd(a.endContainer, a.endOffset); }
  else { r.setEnd(b.endContainer, b.endOffset); }
  return r;
}

export function pointInRange(range, x, y, pad = 4) {
  if (!range) return false;
  try {
    return [...range.getClientRects()].some(b => x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad);
  } catch { return false; }
}

/**
 * attachHold(doc, target, { root, onStart(range, point), onExtend(range), onEnd(range), enabled() })
 * Returns { wasHold() } – true right after a hold, so the engine can ignore the following click/swipe.
 */
export function attachHold(doc, target, opts) {
  let timer = null, sx = 0, sy = 0, holding = false, first = null, current = null, lastHoldEnd = 0, touchId = null;
  const enabled = () => !opts.enabled || opts.enabled();

  const begin = (x, y) => {
    sx = x; sy = y;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const r = wordRangeAt(doc, sx, sy, opts.root);
      if (!r) return;
      holding = true;
      first = current = r;
      try { doc.getSelection()?.removeAllRanges(); } catch {}
      doc.body.style.userSelect = doc.body.style.webkitUserSelect = 'none';
      try { navigator.vibrate?.(12); } catch {}
      opts.onStart?.(r, { x: sx, y: sy });
    }, HOLD_MS);
  };
  const move = (x, y, e) => {
    if (timer && Math.hypot(x - sx, y - sy) > MOVE_TOL) { clearTimeout(timer); timer = null; }
    if (!holding) return;
    e.preventDefault();
    const r = wordRangeAt(doc, x, y, opts.root);
    if (!r) return;
    const span = spanRanges(first, r);
    if (current && span.compareBoundaryPoints(Range.START_TO_START, current) === 0 && span.compareBoundaryPoints(Range.END_TO_END, current) === 0) return;
    current = span;
    opts.onExtend?.(span);
  };
  const end = (e) => {
    clearTimeout(timer); timer = null;
    if (!holding) return;
    holding = false;
    lastHoldEnd = Date.now();
    doc.body.style.userSelect = doc.body.style.webkitUserSelect = '';
    e?.preventDefault?.();
    opts.onEnd?.(current);
  };

  target.addEventListener('touchstart', (e) => {
    if (!enabled() || e.touches.length !== 1) { clearTimeout(timer); return; }
    touchId = e.touches[0].identifier;
    begin(e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true });
  target.addEventListener('touchmove', (e) => {
    const t = [...e.touches].find(t => t.identifier === touchId);
    if (t) move(t.clientX, t.clientY, e);
  }, { passive: false });
  target.addEventListener('touchend', end, { passive: false });
  target.addEventListener('touchcancel', end, { passive: false });
  // On phones, stop the browser's own long-press menu on text
  target.addEventListener('contextmenu', (e) => { if (holding || Date.now() - lastHoldEnd < 800) e.preventDefault(); });

  // don't let the browser start dragging text while we are holding
  target.addEventListener('dragstart', (e) => { if (holding || timer) e.preventDefault(); });
  target.addEventListener('mousedown', (e) => {
    if (!enabled() || e.button !== 0 || e.sourceCapabilities?.firesTouchEvents) return;
    begin(e.clientX, e.clientY);
  });
  target.addEventListener('mousemove', (e) => { if (!e.sourceCapabilities?.firesTouchEvents) move(e.clientX, e.clientY, e); });
  target.addEventListener('mouseup', (e) => { if (!e.sourceCapabilities?.firesTouchEvents) end(e); });

  return { wasHold: () => holding || Date.now() - lastHoldEnd < 500 };
}

// CSS that turns off the browser's own long-press text selection on touch screens
// (the hold gesture replaces it; on computers normal mouse selection still works).
export const TOUCH_NOSELECT_CSS = `@media (hover: none) and (pointer: coarse) {
  html, body { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }
}`;
