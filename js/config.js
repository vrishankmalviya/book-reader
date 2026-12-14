// ---------------------------------------------------------------
//  Your settings. The only thing you need to fill in is the
//  Google OAuth Client ID (see README.md, "Google Drive setup").
//  You can also paste it inside the app: Settings → Google Drive.
//
//  passwordHash: the app's lock. It is NOT your password, only a scrambled
//  code made from it (it can't be turned back into the password).
//  Open the app and it shows you how to make this line.
// ---------------------------------------------------------------
window.BOOK_READER_CONFIG = {
  passwordHash:'pbkdf2-sha256$310000$y2aqf0xySDNScT9uvABjgA==$WM/NEBLx/os036EoTXsqP68isv3/q5Mni0q9ltMzCN0=',
  googleClientId: '',            // e.g. '1234567890-abc123.apps.googleusercontent.com'
  driveFolderName: 'My Book Reader',
};
