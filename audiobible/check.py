"""Smoke-test a deployed site: `uv run check-deploy https://bible.joelmath.io`.

Verifies pages, redirects, audio Range support, caching/security headers and the 404 page.
"""

from __future__ import annotations

import argparse
import json
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from urllib.parse import urljoin


@dataclass
class Resp:
    status: int
    headers: dict[str, str]
    body: bytes


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D102
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def get(url: str, headers: dict[str, str] | None = None, limit: int | None = None) -> Resp:
    req = urllib.request.Request(url, headers={"User-Agent": "audio-bible-check/1", **(headers or {})})
    try:
        with OPENER.open(req, timeout=30) as r:
            body = r.read(limit) if limit else r.read()
            return Resp(r.status, {k.lower(): v for k, v in r.headers.items()}, body)
    except urllib.error.HTTPError as e:
        return Resp(e.code, {k.lower(): v for k, v in e.headers.items()}, e.read() if limit is None else b"")


def _pin_dns(host: str, ip: str) -> None:
    real = socket.getaddrinfo

    def getaddrinfo(h, *rest, **kw):
        return real(ip if h == host else h, *rest, **kw)

    socket.getaddrinfo = getaddrinfo


class Checker:
    def __init__(self) -> None:
        self.failed = 0

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        mark = "✓" if ok else "✗"
        print(f"  {mark} {name}" + (f"  ({detail})" if detail and not ok else ""))
        self.failed += not ok
        return ok


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("url", help="site origin, e.g. https://bible.joelmath.io")
    p.add_argument("--chapter", help="chapter page to test (default: first chapter of the first Bible)")
    p.add_argument("--resolve", metavar="IP", help="connect to this IP for the site's host (bypasses local DNS, like curl --resolve)")
    args = p.parse_args()
    if args.resolve:
        _pin_dns(urllib.parse.urlsplit(args.url).hostname, args.resolve)
    base = args.url.rstrip("/") + "/"
    c = Checker()

    print(f"Checking {base}")
    print("Pages")
    home = get(base)
    c.check("home page 200", home.status == 200, str(home.status))
    h = home.headers
    c.check("HTML content type", h.get("content-type", "").startswith("text/html"), h.get("content-type", ""))
    c.check("CSP header", "default-src 'self'" in h.get("content-security-policy", ""))
    c.check("nosniff header", h.get("x-content-type-options") == "nosniff")

    links = re.findall(r'href="(/[^"/]+/)"', home.body.decode())
    bible = next((l for l in links if l not in ("/storage/", "/offline/")), None)
    if not c.check("home links to a Bible", bible is not None):
        sys.exit(1)
    redirect = get(urljoin(base, bible.rstrip("/")))
    c.check(f"{bible.rstrip('/')} redirects to {bible}", redirect.status in (301, 302, 307, 308)
            and redirect.headers.get("location", "").endswith(bible), f"{redirect.status} {redirect.headers.get('location')}")

    manifest = get(urljoin(base, f"{bible}manifest.json"))
    c.check("Bible manifest.json 200", manifest.status == 200, str(manifest.status))
    c.check("manifest.json not cached long", "immutable" not in manifest.headers.get("cache-control", ""),
            manifest.headers.get("cache-control", ""))
    chapter_url = args.chapter or json.loads(manifest.body)["books"][0]["chapters"][0]["url"]

    page = get(urljoin(base, chapter_url))
    c.check(f"chapter page {chapter_url} 200", page.status == 200, str(page.status))
    m = re.search(r'<script type="application/json" class="chapter-data">(.*?)</script>', page.body.decode(), re.S)
    data = json.loads(m.group(1)) if m else None
    if not c.check("chapter data embedded", data is not None):
        sys.exit(1)

    print("Audio")
    for fmt, types in (("webm", ("audio/webm", "video/webm")), ("m4a", ("audio/mp4", "audio/x-m4a", "audio/m4a", "video/mp4"))):
        url = urljoin(base, data["audio"][fmt])
        size = data["size"][fmt]
        r = get(url, {"Range": "bytes=0-99"}, limit=200)
        ct = r.headers.get("content-type", "")
        c.check(f"{fmt}: Range bytes=0-99 → 206", r.status == 206, f"got {r.status}")
        c.check(f"{fmt}: Content-Range", r.headers.get("content-range") == f"bytes 0-99/{size}", r.headers.get("content-range", "missing"))
        c.check(f"{fmt}: 100 bytes returned", len(r.body) == 100, f"{len(r.body)} bytes")
        c.check(f"{fmt}: content type", ct.split(";")[0] in types, ct)
        c.check(f"{fmt}: immutable caching", "immutable" in r.headers.get("cache-control", ""), r.headers.get("cache-control", ""))
        r = get(url, {"Range": f"bytes={size - 50}-"}, limit=200)
        c.check(f"{fmt}: open-ended Range → last 50 bytes", r.status == 206 and len(r.body) == 50, f"{r.status}, {len(r.body)} bytes")

    print("Assets & service worker")
    js = re.search(r'src="(/assets/app\.js\?v=[^"]+)"', home.body.decode())
    if c.check("app.js referenced", js is not None):
        r = get(urljoin(base, js.group(1)), limit=10)
        c.check("app.js immutable", "immutable" in r.headers.get("cache-control", ""), r.headers.get("cache-control", ""))
    sw = get(urljoin(base, "sw.js"))
    c.check("sw.js 200", sw.status == 200, str(sw.status))
    c.check("sw.js not cached long", "immutable" not in sw.headers.get("cache-control", "")
            and "max-age=31536000" not in sw.headers.get("cache-control", ""), sw.headers.get("cache-control", ""))
    c.check("sw.js JavaScript type", "javascript" in sw.headers.get("content-type", ""), sw.headers.get("content-type", ""))
    wm = get(urljoin(base, "manifest.webmanifest"))
    c.check("manifest.webmanifest 200", wm.status == 200, str(wm.status))
    for path in ("storage/", "offline/"):
        r = get(urljoin(base, path))
        c.check(f"/{path} 200", r.status == 200, str(r.status))

    print("Not found")
    nf = get(urljoin(base, "this-page-does-not-exist/"))
    c.check("unknown page → 404", nf.status == 404, str(nf.status))
    c.check("custom 404 page", b"site-header" in nf.body)
    key_json = data["audio"]["webm"].split("?")[0].rsplit(".", 1)[0] + ".json"
    r = get(urljoin(base, key_json))
    c.check("encode records not deployed", r.status == 404, f"{key_json} → {r.status}")

    print()
    if c.failed:
        print(f"{c.failed} check(s) failed")
        sys.exit(1)
    print("All checks passed")
