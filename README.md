# Book Reader

My private EPUB & PDF reader. It runs entirely in the browser, is hosted free on GitHub Pages and has no server and no running costs.

## Features

- **Library**: add EPUB and PDF files. Covers, titles and authors are read automatically. The library has search, sorting, filters (reading / not started / finished / favourites / only in Drive), a "continue reading" card and editable book details.
- **Reading**: page-turn or scroll mode. Tap the left or right edge, swipe, or use the arrow keys to turn pages, and tap the middle to hide the toolbars.
- **Display**: 4 themes (light, sepia, dark, black), text size, font (including a Devanagari option), line spacing, margins and justified text.
- **PDF**: smooth scrolling, sharp pinch-to-zoom (or the zoom buttons; Ctrl + scroll on a computer), fit to width or whole page, a night mode and selectable text.
- **Bookmarks, highlights and notes**: highlight in 4 colours and add notes. Each book has its own list, and there's an "All notes" page that can export everything to Markdown.
- **Read aloud**: uses your device's built-in voices, which are free and work offline. It highlights the sentence being read and turns pages automatically. You can set the speed, voice and pitch, skip forward or back by sentence, and set a sleep timer (minutes or end of chapter). Lock-screen play/pause works on supported phones.
- **Meaning (dictionary)**: select any text the normal way (press on a word and drag the handles to pick as many words as you like). A bar appears with **Meaning**, the highlight colours, note, copy and read-aloud.
  - Tap **Meaning** to see the meaning on a card just above the text. Words that are only partly selected count as whole words.
  - Several words: the app first looks up the whole phrase (idioms such as "break the ice"). If there's no entry for it, the card lists each word's meaning in order.
  - **Tap any word inside a meaning** to open that word's meaning on top of it. You can keep going deeper.
  - **Tap a meaning card** to close only the meanings that were opened from it ("meaning of meaning").
  - **Tap the page** (or ×, or turn the page) to close all the cards.
  - Meanings come from the free Free Dictionary API, with Wiktionary as a fallback (Wiktionary also covers phrases and Hindi words). They need internet the first time; every word you've looked up is saved and works offline afterwards.
- **Search** inside the book, and a **table of contents**.
- **Reading stats**: time read, a daily streak, the last 7 days and the books you've read most.
- **Google Drive sync**: books are uploaded to a "My Book Reader" folder in your Drive. Progress, bookmarks, highlights and settings sync between your phone, laptop and other devices.
- **Installable app (PWA)**: works offline, has its own icon on the home screen, and once installed on a desktop it can open EPUB/PDF files with "Open with".
- **Backup**: export or restore your notes and progress as a JSON file.
- **Books from the website**: put EPUB/PDF files in the repo's `books/` folder and they show up in the library on every device automatically (see `books/README.md`). Note that the repo is public, so anyone with the link can download what's in that folder.

Books you add in the app are **never stored in the GitHub repo**. They live in your browser's storage on each device and in your own Google Drive.

---

## 1. Put it on GitHub Pages (about 5 minutes)

1. On GitHub, create a new repository, for example `book-reader`.
   - On a free GitHub account, GitHub Pages only works for **public** repos. That's fine here: only the app's code is in the repo, never your books or notes. The page also asks search engines not to index it.
2. Upload **the contents of this folder** (`index.html`, `sw.js`, `manifest.webmanifest`, `.nojekyll` and the `css`, `js`, `vendor` and `icons` folders) to the root of the repo.
   - In the browser: **Add file → Upload files**, drag everything in, then **Commit changes**.
   - Or with git:
     ```bash
     cd book-reader
     git init && git add . && git commit -m "Book reader"
     git branch -M main
     git remote add origin https://github.com/YOUR-USERNAME/book-reader.git
     git push -u origin main
     ```
3. In the repo, go to **Settings → Pages → Build and deployment**. Set Source to **Deploy from a branch**, set Branch to `main` and the folder to `/ (root)`, then **Save**.
4. After a minute your app is live at `https://YOUR-USERNAME.github.io/book-reader/`

**Install it on your phone:** open that link in Chrome and choose **⋮ → Add to Home screen / Install app**. On an iPhone, open it in Safari and choose **Share → Add to Home Screen**.

At this point the app already works fully on each device. The next step adds Google Drive sync.

---

## 1b. Set your password (one time)

The app is locked until you set a password, so nobody else can use it.

1. Open your app link. It shows **Set up your password**.
2. Type a password (at least 10 characters, one you don't use anywhere else) twice and tap **Create code**.
3. The app shows a line that starts with `passwordHash:`. Tap **Copy line**.
4. On GitHub, open `js/config.js`, tap the ✏️ pencil, replace the line `passwordHash: '',` with the copied line, and tap **Commit changes**.
5. Wait 1–2 minutes and reopen the app. Type your password. Leave **Keep me signed in on this device** ticked so you don't have to type it every time.

The line in `config.js` is **not** your password. It's a one-way scrambled code that can check a password but can't be turned back into it, so it's safe to have on GitHub.
To change the password: **Settings → Password → Change password** (then do step 4 again). **Settings → Password → Lock now** locks this device.

Be aware: this is a lock for a free public website. It keeps other people out of the app, but the app's code is public, so it's not a bank vault. Files in the `books/` folder can still be downloaded by anyone who knows their exact web address.

---

## 2. Google Drive sync setup (free, about 10 minutes, one time)

Google needs to know which website is allowed to ask for access to your Drive. You do this by creating a free "OAuth Client ID".

1. Go to <https://console.cloud.google.com/> and sign in with the Google account whose Drive you want to use.
2. Create a project: use the project picker at the top, choose **New project**, name it `Book Reader` and click **Create**. Make sure it is selected afterwards.
3. Turn on the Drive API: go to **APIs & Services → Library**, search for **Google Drive API** and click **Enable**.
4. Set up the consent screen: go to **APIs & Services → OAuth consent screen** (it may be called **Google Auth Platform**) and click **Get started**.
   - App name: `Book Reader`. User support email: your email.
   - Audience: **External**.
   - Contact email: your email. Agree to the terms and click **Create**.
   - Under **Audience → Test users**, click **Add users** and add **your own Gmail address** (and the address of anyone else who will use it).
5. Create the Client ID: go to **Clients** (or **Credentials → Create credentials → OAuth client ID**).
   - Application type: **Web application**.
   - **Authorized JavaScript origins**: add `https://YOUR-USERNAME.github.io`
     (only the domain, with no `/book-reader` at the end). To test on your computer, also add `http://localhost:8000`.
   - You don't need any redirect URIs. Click **Create**.
6. Copy the **Client ID**. It looks like `123456789-abc…apps.googleusercontent.com`. Then do **either** of these:
   - paste it into `js/config.js` (`googleClientId: '…'`) and commit, so every device picks it up automatically, **or**
   - open the app and go to **Settings → Google Drive**, then paste it there (you'll need to do this on each device).
7. In the app, tap the **cloud icon → Connect Google Drive**. Google will show "Google hasn't verified this app". That's expected because it's your own private app, so choose **Continue**, then allow both permissions.

Notes:

- The Client ID is not a secret, so it's safe to have it in a public repo. It only works from the website addresses you listed.
- The app asks for only two narrow permissions:
  - `drive.file` lets it see **only files it created itself**. It cannot read the rest of your Drive.
  - `drive.appdata` gives it a hidden folder for the sync data.
  
  Because of this, books you copy into the Drive folder by hand won't appear. Add books through the app instead.
- Google sign-ins from browser apps last about an hour. While you're signed in, the app syncs automatically: when you open it, a little while after changes, and when you leave the app. If the cloud icon shows an orange dot, tap it to sign in again (it's one tap).
- **On a new device:** open the app, connect Drive and tap sync. Your whole library appears with a cloud mark on each book. Tap a book to download it.
- To stop seeing the "unverified app" warning, you can press **Publish app** on the Audience page. These two narrow permissions normally don't need a Google review. This step is optional.

---

## Tips

- **Better voices**: on Android, go to Settings → Text-to-speech and install or select Google's voices (Hindi and many Indian languages are included). The app's voice menu lists every voice your device has. Some phones stop speech when the screen turns off, so leave the screen on while listening. The app keeps it awake automatically during read-aloud.
- **Offloading books**: in Book details (⋮ on a cover, or long-press) you can choose **Remove download (keep in Drive)** to free up phone storage.
- **Keyboard shortcuts** (laptop): ← → or PageUp/PageDown to turn pages, `b` to bookmark.
- **Updating the app**: after changing any file, increase `VERSION` in `sw.js` (for example `'v2'`) so installed copies pick up the new version.
- **Try it locally**: run `python3 -m http.server 8000` in this folder and open <http://localhost:8000>. It doesn't work when opened as a plain file.

## Limitations

- Scanned PDFs (pictures of pages) can be read and highlighted as images, but they have no text, so they can't be searched or read aloud.
- DRM-protected EPUBs (for example from Kindle or some stores) can't be opened by any third-party reader.
- Highlights in PDFs are tied to the zoom-independent page position, so they stay correct at any zoom level.

## Files

```
index.html             app page
css/style.css          design and themes
js/app.js              start-up, routing, adding books
js/library.js          library screen
js/reader.js           reader screen, panels, read-aloud controls
js/engine-epub.js      EPUB rendering (epub.js)
js/engine-pdf.js       PDF rendering (pdf.js)
js/tts.js              read-aloud engine (Web Speech API)
js/hold.js             hold-on-a-word gesture
js/dictionary.js       word meanings (free dictionaries + offline cache)
js/dict-ui.js          stacked meaning cards
js/drive.js, sync.js   Google Drive storage and sync
js/store.js, db.js     on-device database (IndexedDB)
js/panels.js           settings, stats, all notes
js/config.js           ← your Google Client ID goes here
vendor/                epub.js 0.3.93, JSZip 3.10.1, pdf.js 3.11.174 (open-source libraries)
js/server-books.js     books from the website's books/ folder
books/                 put EPUB/PDF files here to have them on every device
sw.js                  offline support
```
