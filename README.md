# images

Paste an image or GIF, put text on it, copy or save it back out. Press `?` for the keys.

It's TypeScript, built with [Bun](https://bun.sh), and ships no packages. The ones in `package.json` are only for checking and testing.

    bun install           # once
    bun run browsers      # once, downloads the browsers for the tests
    bun run dev           # http://localhost:8000, rebuilt on every load
    bun run check         # types
    bun run test          # everything, in Chromium and WebKit

`bun run build` makes the real site in `dist/`: one minified page with its styles, code and first font inside, so it shows up in a single request. A service worker then keeps it on the device, so later visits don't touch the network. A new version appears on the visit after it's downloaded. Pushing to `main` runs the tests, and deploys to GitHub Pages if they pass.

- `src/app.ts`: everything on the page. The current meme is kept in IndexedDB, one draft per tab.
- `src/gif.ts`: reads and writes GIFs.
- `src/workers/encode.ts`: writes PNGs, or JPEGs when saving over a photo.
- `src/workers/gif.ts`: runs `gif.ts` off the page, loaded the first time a GIF is opened.
- `src/workers/sw.ts`: the service worker.

`anton.woff2` is a subset of [Anton](https://fonts.google.com/specimen/Anton) (SIL Open Font License, see `src/anton-OFL.txt`), used where Impact isn't installed.

`font-front.woff2` holds only the letters on the front page. If that text changes, remake it and its `unicode-range` in `style.css`; any missing letter falls back to `font.woff2`.
