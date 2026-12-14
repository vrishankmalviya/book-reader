// Small helpers for text selections.

// Letters, marks (needed for Hindi/Devanagari), digits, apostrophes and hyphens count as part of a word.
const WORD_CHAR = /[\p{L}\p{M}\p{N}'’\-]/u;

// Widen a selection so it starts and ends on whole words.
// The phone's own selection sometimes covers only part of a word (even a single letter,
// depending on the iOS version); the dictionary always gets the full words.
export function snapToWords(range) {
  const r = range.cloneRange();
  try {
    const sc = r.startContainer;
    if (sc.nodeType === 3) {
      let i = r.startOffset;
      while (i > 0 && WORD_CHAR.test(sc.nodeValue[i - 1])) i--;
      r.setStart(sc, i);
    }
    const ec = r.endContainer;
    if (ec.nodeType === 3) {
      let i = r.endOffset;
      while (i < ec.nodeValue.length && WORD_CHAR.test(ec.nodeValue[i])) i++;
      r.setEnd(ec, i);
    }
  } catch {}
  return r;
}

// Selected text, widened to whole words, on one line.
export const wholeWordsText = (range) => snapToWords(range).toString().replace(/\s+/g, ' ').trim();

export function pointInRange(range, x, y, pad = 4) {
  if (!range) return false;
  try {
    return [...range.getClientRects()].some(b => x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad);
  } catch { return false; }
}
