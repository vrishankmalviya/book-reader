// Adds EPUB / PDF files to the library: reads title, author and cover, stores the file locally.
import { sha256Hex, thumbFromUrl, thumbFromSource } from './util.js';
import { getBook, saveBook, putFile } from './store.js';

export function detectType(name, mime) {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.epub') || mime === 'application/epub+zip') return 'epub';
  if (n.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  return null;
}

const baseTitle = (name) => (name || 'Untitled').replace(/\.(epub|pdf)$/i, '').replace(/[_]+/g, ' ').trim();

async function epubInfo(buffer, fileName) {
  const book = window.ePub(buffer.slice(0));
  await book.ready.catch(() => {});
  const meta = await book.loaded.metadata;
  let cover = null;
  try {
    const url = await book.coverUrl();
    if (url) cover = await thumbFromUrl(url);
  } catch {}
  book.destroy();
  return { title: meta.title || baseTitle(fileName), author: meta.creator || '', cover, language: meta.language || '' };
}

async function pdfInfo(buffer, fileName) {
  const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;
  let title = '', author = '';
  try {
    const { info } = await pdf.getMetadata();
    title = (info?.Title || '').trim();
    author = (info?.Author || '').trim();
  } catch {}
  // Many PDFs have junk titles like "Microsoft Word - doc1.docx"; prefer the file name then.
  if (!title || /^(untitled|microsoft word|document\d*)/i.test(title) || /\.(docx?|pdf)$/i.test(title)) title = baseTitle(fileName);
  let cover = null;
  try {
    const page = await pdf.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const scale = 360 / vp.width;
    const v = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = v.width; c.height = v.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
    cover = thumbFromSource(c, c.width, c.height);
  } catch {}
  const pages = pdf.numPages;
  pdf.destroy();
  return { title, author, cover, pages };
}

// Returns { book, isNew }.
// id: use this id instead of one made from the file's contents (books from the website).
export async function importFile(file, { driveId = null, id: forcedId = null } = {}) {
  const type = detectType(file.name, file.type);
  if (!type) throw new Error(`${file.name}: only EPUB and PDF files are supported`);
  const buffer = await file.arrayBuffer();
  const id = forcedId || (await sha256Hex(buffer)).slice(0, 24);
  const existing = await getBook(id);
  const blob = new Blob([buffer], { type: type === 'epub' ? 'application/epub+zip' : 'application/pdf' });

  // a website book that was only a placeholder: read its real title, author and cover now
  if (existing && !existing.deleted && !(existing.serverPath && !existing.cover && !existing.hasLocal)) {
    if (!existing.hasLocal) {
      await putFile(id, blob);
      existing.hasLocal = true;
      if (driveId) existing.driveId = driveId;
      await saveBook(existing, { touch: false });
    }
    return { book: existing, isNew: false };
  }

  const info = type === 'epub' ? await epubInfo(buffer, file.name) : await pdfInfo(buffer, file.name);
  await putFile(id, blob);
  const now = Date.now();
  const book = {
    ...(existing || {}),          // re-adding a book you removed brings back its notes/progress
    id, type,
    fileName: file.name,
    size: file.size,
    // keep a title given in books.json (website books) instead of the one read from the file
    title: existing?.serverPath && existing.title && existing.title !== baseTitle(file.name) ? existing.title : info.title,
    author: info.author,
    cover: info.cover,
    pages: info.pages || null,
    language: info.language || '',
    addedAt: existing?.addedAt || now,
    lastOpened: existing?.lastOpened || 0,
    progress: existing?.progress || 0,
    position: existing?.position || null,
    readingTime: existing?.readingTime || 0,
    favorite: existing?.favorite || false,
    status: existing?.status || 'unread',   // unread | reading | finished
    driveId: driveId || existing?.driveId || null,
    hasLocal: true,
    deleted: false,
    removeFromCloud: false,
  };
  await saveBook(book);
  return { book, isNew: true };
}
