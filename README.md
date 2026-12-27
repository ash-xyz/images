# images

Paste an image or GIF, put text on it, copy or save it back out. Press `?` for the keys.

To work on it, serve `public/` as it is:

    python3 -m http.server 8000 -d public

`python3 build.py` makes the real site in `dist/`: one minified page with its styles, code and first font inside, so it shows up in a single request. `sw.js` then keeps it on the device, so later visits don't touch the network. A new version appears on the visit after it's downloaded. Pushing to `main` builds and deploys to GitHub Pages.

- `app.js`: everything on the page. The current meme is kept in IndexedDB, one draft per tab.
- `encode.js`: worker that writes PNGs, or JPEGs when saving over a photo.
- `gif.js`: worker that reads and writes GIFs, loaded the first time one is opened.

`anton.woff2` is a subset of [Anton](https://fonts.google.com/specimen/Anton) (SIL Open Font License, see `public/anton-OFL.txt`), used where Impact isn't installed.

`font-front.woff2` holds only the letters on the front page. If that text changes, remake it and its `unicode-range` in `style.css`; any missing letter falls back to `font.woff2`.
