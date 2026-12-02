# Audio Bible

A minimal static website for listening to audio Bibles. No backend: a Python build
script turns `data/` into a static site in `dist/`.

## Requirements

- [uv](https://docs.astral.sh/uv/) (Python 3.12 is fetched automatically)
- Node.js (for bundling the TypeScript player with esbuild)
- ffmpeg / ffprobe

```sh
npm install
uv run build          # scan, encode audio (incremental), render pages
uv run serve          # http://127.0.0.1:8000
```

Useful build flags:

| flag | |
|---|---|
| `--bible osti` | only build one Bible (repeatable) |
| `--books MAT,JHN` | only encode these books |
| `--no-audio` | skip encoding; re-render pages/assets only (fast) |
| `--force` | re-encode everything |
| `--jobs N` | parallel encoders (default: CPU count) |
| `-v` | list every skipped/odd source file |

## Offline & install

- A service worker (`web/src/sw.ts` → `dist/sw.js`) precaches the app shell for each build: home,
  Bible indexes, manifests, assets, icons, `/storage/` and `/offline/`.
- Audio is **only** saved when the user taps a download button (chapter, book or whole Bible).
  One format per device (Opus, or AAC where Opus isn't supported) plus the chapter page are
  stored in Cache Storage; the service worker serves them with Range support.
- Audio URLs carry the encode key (`?v=…`). When a chapter is re-encoded or the site is rebuilt,
  downloaded chapters are refreshed in the background the next time the app is online.
- `/storage/` shows usage and lets you remove downloads.
- Installable as a PWA (`manifest.webmanifest`; icons generated from `assets/icon.png`).

## Tests

```sh
npx playwright install chromium webkit firefox   # once
npm test                                         # all engines
npx playwright test --project=firefox            # one engine
npm run typecheck
```

The suite generates a tiny dataset (`tests/make_fixtures.py` → `tests/.work/`), builds it, and
tests browsing, playback, verse navigation, downloads, offline playback with seeking,
auto-advance offline, removal, background refresh of stale downloads and installability.
Offline tests stop the test's own server in addition to `setOffline()`, because Playwright's
offline emulation doesn't cover service-worker requests in every engine.

## Deploying (Cloudflare)

Production runs on a Cloudflare Worker at **https://bible.joelmath.io**:

- Static files (`dist/` minus audio) are served as Workers static assets, with caching and
  security headers from the generated `dist/_headers`.
- Audio lives in the R2 bucket `audio-bible-audio` and is served by `worker/index.ts`, which
  handles Range, `If-Range`, `If-None-Match` and `HEAD`. Static assets alone return `200` for
  Range requests, which breaks streaming in Safari and seeking elsewhere.

One-time setup:

```sh
npx wrangler login
npx wrangler r2 bucket create audio-bible-audio   # after enabling R2 in the dashboard
```

Deploy:

```sh
npm run deploy          # build → upload changed audio to R2 → deploy Worker + assets
uv run check-deploy https://bible.joelmath.io
npm run preview         # same, but as a preview version (doesn't replace production)
```

`uv run r2-sync` uploads only audio whose encode key or size changed (tracked in
`.r2-state/remote.json`); `--prune` also deletes objects no longer built, `--dry-run` shows the plan.

Analytics: [Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/) (no cookies).
Put the site token in `site.json` (`cloudflareAnalyticsToken`). The beacon is only loaded when
the page runs on `host`, so local runs and tests never report; the CSP allows Cloudflare's
analytics domains only when a token is set.

Local Cloudflare-like run (Worker + local R2):

```sh
npm run cf:dev                              # syncs audio into local R2, serves on :8787
uv run check-deploy http://localhost:8787
```

## Adding a Bible

Create `data/<Name>/` with audio in either layout, plus an optional `bible.json`:

```
verse-files     <BOOK>/<chapter>/<chapter>_<verse>.<ext>   one clip per verse (gives verse navigation)
chapter-files   <BOOK>_<chapter>.<ext>                      one file per chapter
```

Book codes are USFM (`MAT`, `1CO`, `REV`, …). Files that don't match are skipped and reported.

```json
{
  "enabled": true,           // false = keep in data/ but leave out of the site and deploys
  "name": "Osti",            // display name (default: folder name)
  "id": "osti",              // URL slug (default: lower-cased folder name)
  "layout": "verse-files",   // or "chapter-files" (auto-detected if omitted)
  "bookNames": "te",         // book name table in web/books/ (falls back to English)
  "ui": "en",                // interface strings in web/i18n/ (falls back to English)
  "verseGap": 0.3            // seconds of silence between joined verse clips
}
```

## Translating

- Interface strings: `web/i18n/<lang>.json` (missing keys fall back to `en.json`).
- Book names: `web/books/<lang>.json` (missing books fall back to `en.json`).

## Output

```
dist/
  index.html                         Bible list
  <bible>/index.html                 books → chapters
  <bible>/<book>/<ch>/index.html     chapter page (player, verse grid)
  <bible>/manifest.json              books, chapters, durations
  <bible>/audio/<book>/<ch>.webm     Opus 32 kbps mono
  <bible>/audio/<book>/<ch>.m4a      AAC 56 kbps mono (fallback)
  <bible>/audio/<book>/<ch>.json     duration + verse start times; also the encode cache key
  assets/                            app.js, app.css, icons/
  sw.js, manifest.webmanifest        service worker, PWA manifest
  storage/, offline/                 downloads page, offline fallback
```

## Layout

- `audiobible/` – Python build: source scanning (`sources.py`), encoding (`audio.py`),
  page rendering (`site.py`), local server with Range support (`serve.py`).
- `web/` – templates (Jinja2), TypeScript (`src/`: player, navigation, downloads, service worker),
  CSS, i18n and book names.
- `tests/` – Playwright end-to-end tests.
