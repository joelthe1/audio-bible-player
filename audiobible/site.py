"""Render static HTML pages, manifests, icons, the service worker and front-end assets into dist/."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from functools import cache
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, select_autoescape

from .sources import Bible

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
ICON_SOURCE = ROOT / "assets" / "icon.png"
FALLBACK_LANG = "en"
FORMATS = ("webm", "m4a")
THEME_LIGHT = "#faf8f4"
THEME_DARK = "#151412"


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


# ---- assets -----------------------------------------------------------------

def _esbuild() -> str:
    esbuild = ROOT / "node_modules" / ".bin" / "esbuild"
    if not esbuild.exists():
        raise SystemExit("esbuild not found — run `npm install` first")
    return str(esbuild)


def _versioned(out: Path, rel: str) -> str:
    digest = hashlib.sha256((out / rel).read_bytes()).hexdigest()[:10]
    return f"/{rel}?v={digest}"


def build_assets(out: Path) -> dict[str, str]:
    """Bundle the page script + CSS with esbuild; returns cache-busted URLs."""
    assets = out / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    common = ["--bundle", "--minify", "--log-level=warning"]
    subprocess.run([_esbuild(), str(WEB / "src" / "main.ts"), f"--outfile={assets / 'app.js'}",
                    "--format=esm", "--target=es2020", "--sourcemap", *common], check=True)
    subprocess.run([_esbuild(), str(WEB / "styles" / "app.css"), f"--outfile={assets / 'app.css'}",
                    *common], check=True)
    return {"js": _versioned(out, "assets/app.js"), "css": _versioned(out, "assets/app.css")}


def build_icons(out: Path) -> dict[str, str]:
    """Generate favicon / PWA / Apple touch icons from assets/icon.png."""
    from PIL import Image

    icons = out / "assets" / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    if not ICON_SOURCE.exists():
        raise SystemExit(f"missing {ICON_SOURCE}")
    src = Image.open(ICON_SOURCE).convert("RGBA")

    def save(name: str, size: int, flatten: bool) -> None:
        img = src
        if flatten:  # platforms that apply their own mask need a full-bleed square
            bg = Image.new("RGBA", src.size, (255, 255, 255, 255))
            img = Image.alpha_composite(bg, src).convert("RGB")
        img.resize((size, size), Image.LANCZOS).save(icons / name, optimize=True)

    save("icon-32.png", 32, False)
    save("icon-192.png", 192, False)
    save("icon-512.png", 512, False)
    save("maskable-512.png", 512, True)
    save("apple-touch-icon.png", 180, True)
    return {name.split(".")[0]: _versioned(out, f"assets/icons/{name}") for name in
            ("icon-32.png", "icon-192.png", "icon-512.png", "maskable-512.png", "apple-touch-icon.png")}


def build_service_worker(out: Path, build_id: str, shell: list[str]) -> None:
    subprocess.run([
        _esbuild(), str(WEB / "src" / "sw.ts"), f"--outfile={out / 'sw.js'}",
        "--bundle", "--minify", "--format=iife", "--target=es2020", "--log-level=warning",
        f"--define:__BUILD__={json.dumps(build_id)}",
        f"--define:__SHELL__={json.dumps(shell)}",
    ], check=True)


def write_web_manifest(out: Path, t: dict, lang: str, icons: dict[str, str]) -> str:
    manifest = {
        "name": t["site_title"],
        "short_name": t["site_title"],
        "lang": lang,
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": THEME_LIGHT,
        "theme_color": THEME_LIGHT,
        "icons": [
            {"src": icons["icon-192"], "sizes": "192x192", "type": "image/png", "purpose": "any"},
            {"src": icons["icon-512"], "sizes": "512x512", "type": "image/png", "purpose": "any"},
            {"src": icons["maskable-512"], "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
        ],
    }
    (out / "manifest.webmanifest").write_text(json.dumps(manifest, ensure_ascii=False, indent=1))
    return _versioned(out, "manifest.webmanifest")


# ---- hosting (Cloudflare Workers static assets) -------------------------------

ANALYTICS_SCRIPT = "https://static.cloudflareinsights.com"
ANALYTICS_BEACON = "https://cloudflareinsights.com"


def site_config() -> dict:
    """Optional site.json: {"host": ..., "cloudflareAnalyticsToken": ...}.

    AB_SITE_JSON may point to another file (used by the tests).
    """
    return _json(Path(os.environ.get("AB_SITE_JSON", ROOT / "site.json")))


def analytics_config() -> dict | None:
    cfg = site_config()
    token, host = cfg.get("cloudflareAnalyticsToken"), cfg.get("host")
    return {"token": token, "host": host} if token and host else None


def csp(analytics: bool) -> str:
    extra_script = f" {ANALYTICS_SCRIPT}" if analytics else ""
    extra_connect = f" {ANALYTICS_BEACON}" if analytics else ""
    return "; ".join([
        "default-src 'self'",
        f"script-src 'self'{extra_script}",
        "style-src 'self'",
        "img-src 'self'",
        "media-src 'self'",
        f"connect-src 'self'{extra_connect}",
        "manifest-src 'self'",
        "worker-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ])


IMMUTABLE = "public, max-age=31536000, immutable"
REVALIDATE = "no-cache"


def write_hosting_files(out: Path) -> None:
    """`_headers` (caching + security) and `.assetsignore` for Cloudflare.

    Long-lived caching is only used for URLs that carry a ?v= content hash or encode key.
    """
    rules = [
        ("/*", {
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
            "Content-Security-Policy": csp(analytics_config() is not None),
        }),
        ("/assets/*", {"Cache-Control": IMMUTABLE}),
        ("/sw.js", {"Cache-Control": REVALIDATE}),
        ("/manifest.webmanifest", {"Cache-Control": REVALIDATE}),
        ("/*/manifest.json", {"Cache-Control": REVALIDATE}),
    ]
    lines = []
    for path, headers in rules:
        lines.append(path)
        lines += [f"  {k}: {v}" for k, v in headers.items()]
    (out / "_headers").write_text("\n".join(lines) + "\n")

    # Audio is served from R2 by the Worker; the rest exist for the build only.
    (out / ".assetsignore").write_text("\n".join([
        "*/audio/",
        "*.map",
        ".DS_Store",
    ]) + "\n")


# ---- pages ------------------------------------------------------------------

def render_site(out: Path, bibles: list[tuple[Bible, dict[tuple[str, int], dict]]]) -> None:
    env = Environment(
        loader=FileSystemLoader(WEB / "templates"),
        autoescape=select_autoescape(["html", "j2"]),
        trim_blocks=True, lstrip_blocks=True,
    )
    site_bibles = [_bible_view(out, b, audio) for b, audio in bibles]
    home_lang = site_bibles[0]["ui"] if len(site_bibles) == 1 else FALLBACK_LANG

    assets = build_assets(out)
    icons = build_icons(out)
    assets["webmanifest"] = write_web_manifest(out, strings(home_lang), home_lang, icons)
    assets["icons"] = icons

    # Identifies this build's HTML; downloaded pages from older builds get refreshed.
    analytics = analytics_config()
    build_id = _build_id(site_bibles, {**assets, "analytics": analytics})
    common = dict(assets=assets, build_id=build_id, theme_light=THEME_LIGHT, theme_dark=THEME_DARK,
                  analytics=analytics)

    def write(rel: str, html: str) -> None:
        path = out / rel / "index.html" if rel else out / "index.html"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(html)

    def render(template: str, lang: str, **ctx) -> str:
        return env.get_template(template).render(t=strings(lang), lang=lang, **common, **ctx)

    write("", render("home.html.j2", home_lang, bibles=site_bibles))
    bible_list = [{"id": b["id"], "name": b["name"]} for b in site_bibles]
    write("storage", render("storage.html.j2", home_lang, bibles=bible_list))
    write("offline", render("offline.html.j2", home_lang))
    (out / "404.html").write_text(render("404.html.j2", home_lang))
    write_hosting_files(out)

    for bible in site_bibles:
        ctx = dict(bible=bible)
        write(bible["id"], render("bible.html.j2", bible["ui"], **ctx))
        (out / bible["id"] / "manifest.json").write_text(json.dumps(_manifest(bible), ensure_ascii=False))

        flat = [(book, ch) for book in bible["books"] for ch in book["chapters"] if ch["available"]]
        for i, (book, ch) in enumerate(flat):
            prev = flat[i - 1] if i > 0 else None
            nxt = flat[i + 1] if i + 1 < len(flat) else None
            data = {
                "id": f"{bible['id']}/{book['slug']}/{ch['n']}",
                "url": ch["url"],
                "title": f"{book['name']} {ch['n']}",
                "bible": bible["name"],
                "audio": ch["audio"],
                "size": ch["size"],
                "duration": ch["duration"],
                "verses": ch["verses"],
                "prev": prev[1]["url"] if prev else None,
                "next": nxt[1]["url"] if nxt else None,
            }
            write(ch["url"].strip("/"), render(
                "chapter.html.j2", bible["ui"], **ctx, book=book, chapter=ch, data=data,
                prev=prev and {"url": prev[1]["url"], "title": f"{prev[0]['name']} {prev[1]['n']}"},
                next=nxt and {"url": nxt[1]["url"], "title": f"{nxt[0]['name']} {nxt[1]['n']}"},
            ))

    shell = ["/", "/offline/", "/storage/", assets["js"], assets["css"], assets["webmanifest"],
             *icons.values()]
    for b in site_bibles:
        shell += [f"/{b['id']}/", f"/{b['id']}/manifest.json"]
    build_service_worker(out, build_id, shell)


def _build_id(site_bibles: list[dict], assets: dict) -> str:
    h = hashlib.sha256()
    h.update(json.dumps([site_bibles, assets], sort_keys=True, ensure_ascii=False).encode())
    for path in sorted([*(WEB / "templates").glob("*"), *(WEB / "i18n").glob("*"), *(WEB / "books").glob("*")]):
        h.update(path.name.encode())
        h.update(path.read_bytes())
    return h.hexdigest()[:12]


def _bible_view(out: Path, bible: Bible, audio: dict[tuple[str, int], dict]) -> dict:
    books = []
    for code in bible.books:
        name, name_lang = book_name(code, bible.book_names)
        slug = code.lower()
        chapters = []
        for n in range(1, max(bible.chapters[code]) + 1):
            meta = audio.get((code, n))
            base = out / bible.id / "audio" / slug / str(n)
            available = meta is not None and all(base.with_suffix(f".{f}").exists() for f in FORMATS)
            chapters.append({
                "n": n,
                "available": available,
                "url": f"/{bible.id}/{slug}/{n}/",
                "audio": {f: f"/{bible.id}/audio/{slug}/{n}.{f}?v={meta['key']}" for f in FORMATS} if available else None,
                "size": {f: base.with_suffix(f".{f}").stat().st_size for f in FORMATS} if available else None,
                "duration": meta["duration"] if available else None,
                "verses": meta["verses"] if available else None,
            })
        books.append({"code": code, "slug": slug, "name": name, "name_lang": name_lang, "chapters": chapters})
    return {"id": bible.id, "name": bible.name, "ui": bible.ui, "books": books}


def _manifest(bible: dict) -> dict:
    return {
        "id": bible["id"],
        "name": bible["name"],
        "books": [
            {
                "code": b["code"], "slug": b["slug"], "name": b["name"], "lang": b["name_lang"],
                "chapters": [
                    {"n": c["n"], "url": c["url"], "audio": c["audio"], "size": c["size"],
                     "duration": c["duration"], "verses": len(c["verses"]) if c["verses"] else None}
                    for c in b["chapters"] if c["available"]
                ],
            }
            for b in bible["books"]
        ],
    }


def clean_pages(out: Path, bible_id: str) -> None:
    """Remove generated pages and manifest for a Bible but keep its encoded audio."""
    root = out / bible_id
    if not root.exists():
        return
    for child in root.iterdir():
        if child.name == "audio":
            continue
        if child.is_dir():
            shutil.rmtree(child)
        else:
            child.unlink()
