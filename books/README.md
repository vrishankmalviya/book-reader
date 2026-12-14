# Books folder

Put EPUB or PDF files in this folder and they appear in the app's library on every device.

- On GitHub: open this `books` folder, then **Add file → Upload files**, drop your books in and **Commit changes**.
- Wait 1–2 minutes for GitHub Pages to update, then open (or reopen) the app.
- A book downloads the first time you tap it and is then kept on the device, so it works offline.
- Delete a file here and it disappears from the app (except on devices where it was already downloaded).

**Important:** this repository is public, so anyone who has the link can download the files in this folder.
Only put books here that you are allowed to share, such as free or public-domain books or your own documents.

Size limits: GitHub's upload page takes files up to 25 MB (up to 100 MB with git).

Optional: to set nicer titles, add a `books.json` file in this folder:

```json
[
  { "file": "my-book.pdf", "title": "My Book", "author": "Some Author" },
  "another-book.epub"
]
```

If `books.json` exists, only the files listed in it are shown.
