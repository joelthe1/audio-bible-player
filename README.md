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

## Adding a Bible

Create `data/<Name>/` with audio in either layout, plus an optional `bible.json`:

```
verse-files     <BOOK>/<chapter>/<chapter>_<verse>.<ext>   one clip per verse (gives verse navigation)
chapter-files   <BOOK>_<chapter>.<ext>                      one file per chapter
```

Book codes are USFM (`MAT`, `1CO`, `REV`, …). Files that don't match are skipped and reported.

```json
{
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
  assets/                            app.js, app.css
```

## Layout

- `audiobible/` – Python build: source scanning (`sources.py`), encoding (`audio.py`),
  page rendering (`site.py`), local server with Range support (`serve.py`).
- `web/` – templates (Jinja2), TypeScript player (`src/`), CSS, i18n and book names.
