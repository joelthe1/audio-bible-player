"""Render static HTML pages, manifests and front-end assets into dist/."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from functools import cache
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, select_autoescape

from .sources import Bible

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
FALLBACK_LANG = "en"


@cache
def _json(path: Path) -> dict:
    return json.loads(path.read_text()) if path.exists() else {}


def strings(lang: str) -> dict[str, str]:
    """UI strings for `lang`, falling back to English per key."""
    return {**_json(WEB / "i18n" / f"{FALLBACK_LANG}.json"), **_json(WEB / "i18n" / f"{lang}.json")}


def book_name(code: str, lang: str) -> tuple[str, str]:
    """(name, language-of-name), falling back to English."""
    for candidate in (lang, FALLBACK_LANG):
        name = _json(WEB / "books" / f"{candidate}.json").get(code)
        if name:
            return name, candidate
    return code, FALLBACK_LANG


def build_assets(out: Path) -> dict[str, str]:
    """Bundle TS + CSS with esbuild; returns cache-busted URLs."""
    esbuild = ROOT / "node_modules" / ".bin" / "esbuild"
    if not esbuild.exists():
        raise SystemExit("esbuild not found — run `npm install` first")
    assets = out / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    common = ["--bundle", "--minify", "--log-level=warning"]
    subprocess.run([str(esbuild), str(WEB / "src" / "main.ts"), f"--outfile={assets / 'app.js'}",
                    "--format=esm", "--target=es2020", "--sourcemap", *common], check=True)
    subprocess.run([str(esbuild), str(WEB / "styles" / "app.css"), f"--outfile={assets / 'app.css'}",
                    *common], check=True)

    def url(name: str) -> str:
        digest = hashlib.sha256((assets / name).read_bytes()).hexdigest()[:10]
        return f"/assets/{name}?v={digest}"

    return {"js": url("app.js"), "css": url("app.css")}


def render_site(out: Path, bibles: list[tuple[Bible, dict[tuple[str, int], dict]]]) -> None:
    env = Environment(
        loader=FileSystemLoader(WEB / "templates"),
        autoescape=select_autoescape(["html", "j2"]),
        trim_blocks=True, lstrip_blocks=True,
    )
    assets = build_assets(out)

    def write(rel: str, html: str) -> None:
        path = out / rel / "index.html" if rel else out / "index.html"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(html)

    site_bibles = [_bible_view(b, audio) for b, audio in bibles]

    # Home: list of Bibles (redirects when there is only one).
    home_lang = site_bibles[0]["ui"] if len(site_bibles) == 1 else FALLBACK_LANG
    write("", env.get_template("home.html.j2").render(
        t=strings(home_lang), lang=home_lang, assets=assets, bibles=site_bibles,
    ))

    for bible in site_bibles:
        t = strings(bible["ui"])
        ctx = dict(t=t, lang=bible["ui"], assets=assets, bible=bible)
        write(bible["id"], env.get_template("bible.html.j2").render(**ctx))
        (out / bible["id"] / "manifest.json").write_text(json.dumps(_manifest(bible), ensure_ascii=False))

        flat = [(book, ch) for book in bible["books"] for ch in book["chapters"] if ch["available"]]
        for i, (book, ch) in enumerate(flat):
            prev = flat[i - 1] if i > 0 else None
            nxt = flat[i + 1] if i + 1 < len(flat) else None
            data = {
                "id": f"{bible['id']}/{book['code']}/{ch['n']}",
                "url": ch["url"],
                "title": f"{book['name']} {ch['n']}",
                "bible": bible["name"],
                "audio": {"webm": ch["audio"] + ".webm", "m4a": ch["audio"] + ".m4a"},
                "duration": ch["duration"],
                "verses": ch["verses"],
                "prev": prev[1]["url"] if prev else None,
                "next": nxt[1]["url"] if nxt else None,
            }
            write(ch["url"].strip("/"), env.get_template("chapter.html.j2").render(
                **ctx, book=book, chapter=ch, data=data,
                prev=prev and {"url": prev[1]["url"], "title": f"{prev[0]['name']} {prev[1]['n']}"},
                next=nxt and {"url": nxt[1]["url"], "title": f"{nxt[0]['name']} {nxt[1]['n']}"},
            ))


def _bible_view(bible: Bible, audio: dict[tuple[str, int], dict]) -> dict:
    books = []
    for code in bible.books:
        name, name_lang = book_name(code, bible.book_names)
        slug = code.lower()
        chapters = []
        for n in range(1, max(bible.chapters[code]) + 1):
            meta = audio.get((code, n))
            chapters.append({
                "n": n,
                "available": meta is not None,
                "url": f"/{bible.id}/{slug}/{n}/",
                "audio": f"/{bible.id}/audio/{slug}/{n}",
                "duration": meta["duration"] if meta else None,
                "verses": meta["verses"] if meta else None,
            })
        books.append({"code": code, "slug": slug, "name": name, "name_lang": name_lang, "chapters": chapters})
    return {"id": bible.id, "name": bible.name, "ui": bible.ui, "books": books}


def _manifest(bible: dict) -> dict:
    return {
        "id": bible["id"],
        "name": bible["name"],
        "books": [
            {
                "code": b["code"], "name": b["name"], "lang": b["name_lang"],
                "chapters": [
                    {"n": c["n"], "url": c["url"], "audio": c["audio"], "duration": c["duration"],
                     "verses": len(c["verses"]) if c["verses"] else None}
                    for c in b["chapters"] if c["available"]
                ],
            }
            for b in bible["books"]
        ],
    }


def clean_pages(out: Path, bible_id: str) -> None:
    """Remove generated pages for a Bible but keep encoded audio."""
    root = out / bible_id
    if not root.exists():
        return
    for child in root.iterdir():
        if child.is_dir() and child.name != "audio":
            shutil.rmtree(child)
