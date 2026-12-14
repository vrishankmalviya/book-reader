// Word meanings from free, key-less dictionaries:
//   1) Free Dictionary API (dictionaryapi.dev) – English words, phonetics, audio
//   2) Wiktionary (en.wiktionary.org) – fallback, also covers phrases and Hindi/other-language words
// Every result is cached on the device, so words you looked up before also work offline.
import { db } from './db.js';

const mem = new Map();

export function cleanTerm(t) {
  return (t || '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
}

const stripHtml = (h) => {
  const d = document.createElement('div');
  d.innerHTML = h || '';
  return (d.textContent || '').replace(/\s+/g, ' ').trim();
};

async function fromFreeDictionary(term) {
  const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('dictionary ' + res.status);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) return null;
  const byPos = new Map();
  let phonetic = '', audio = '';
  for (const e of data) {
    phonetic = phonetic || e.phonetic || e.phonetics?.find(p => p.text)?.text || '';
    audio = audio || e.phonetics?.find(p => p.audio)?.audio || '';
    for (const m of e.meanings || []) {
      const cur = byPos.get(m.partOfSpeech) || { pos: m.partOfSpeech, defs: [], syn: [] };
      for (const d of m.definitions || []) cur.defs.push({ d: d.definition, ex: d.example || '' });
      cur.syn.push(...(m.synonyms || []), ...(m.definitions || []).flatMap(d => d.synonyms || []));
      byPos.set(m.partOfSpeech, cur);
    }
  }
  const meanings = [...byPos.values()].map(m => ({ ...m, syn: [...new Set(m.syn)].slice(0, 8) }));
  return { term: data[0].word || term, phonetic, audio, meanings, source: 'Free Dictionary' };
}

async function fromWiktionary(term) {
  for (const t of [...new Set([term, term.toLowerCase()])]) {
    const res = await fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(t.replace(/ /g, '_'))}`);
    if (res.status === 404) continue;
    if (!res.ok) throw new Error('wiktionary ' + res.status);
    const data = await res.json();
    const langs = data.en ? ['en', ...Object.keys(data).filter(k => k !== 'en')] : Object.keys(data);
    const meanings = [];
    for (const lang of langs) {
      for (const block of data[lang] || []) {
        const defs = (block.definitions || []).map(d => ({ d: stripHtml(d.definition), ex: stripHtml(d.examples?.[0] || '') })).filter(d => d.d);
        if (defs.length) meanings.push({ pos: block.partOfSpeech + (lang !== 'en' ? ` (${block.language})` : ''), defs, syn: [] });
      }
      if (meanings.length) break;
    }
    if (meanings.length) return { term: t, phonetic: '', audio: '', meanings, source: 'Wiktionary' };
  }
  return null;
}

const MAX_WORDS = 12;

// Returns {term, phonetic, audio, meanings:[{pos, defs:[{d, ex}], syn}], source} or {notFound:true},
// or for several words with no entry as a phrase: {phrase:true, term, words:[{word, result}], more}
export async function lookup(raw) {
  const term = cleanTerm(raw);
  const result = await lookupOne(term);
  const words = term.split(' ').filter(Boolean);
  if (words.length < 2 || !result.notFound) return result;
  // No entry for the whole phrase: give the meaning of each word, in reading order.
  const list = words.slice(0, MAX_WORDS);
  const results = await Promise.all(list.map(w => lookupOne(w)));
  return { phrase: true, term, words: list.map((word, i) => ({ word: cleanTerm(word), result: results[i] })), more: words.length - list.length };
}

async function lookupOne(raw) {
  const term = cleanTerm(raw);
  if (!term) return { notFound: true, term: raw };
  const key = 'dict:' + term.toLowerCase();
  if (mem.has(key)) return mem.get(key);
  const cached = await db.getMeta(key);
  if (cached) { mem.set(key, cached); return cached; }
  if (!navigator.onLine) return { offline: true, term };

  let result = null;
  const isAscii = /^[\x00-\x7f]+$/.test(term);
  try {
    if (isAscii) result = await fromFreeDictionary(term.toLowerCase());
  } catch {}
  if (!result) {
    try { result = await fromWiktionary(term); }
    catch { return { error: true, term }; }
  }
  if (!result) result = { notFound: true, term };
  mem.set(key, result);
  db.setMeta(key, result).catch(() => {});
  return result;
}
