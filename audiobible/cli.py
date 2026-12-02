"""Command-line entry points: `uv run build` and `uv run serve`."""

from __future__ import annotations

import argparse
import os
import time
from pathlib import Path

from . import audio, site, sources

ROOT = Path(__file__).resolve().parent.parent


def build_main() -> None:
    p = argparse.ArgumentParser(description="Build the static audio Bible site into dist/.")
    p.add_argument("--data", type=Path, default=ROOT / "data", help="source directory (default: data/)")
    p.add_argument("--out", type=Path, default=ROOT / "dist", help="output directory (default: dist/)")
    p.add_argument("--bible", action="append", help="only build these Bible ids (repeatable)")
    p.add_argument("--books", help="only encode these books, e.g. MAT,JHN (pages use whatever is encoded)")
    p.add_argument("--no-audio", action="store_true", help="skip encoding; use already encoded audio")
    p.add_argument("--force", action="store_true", help="re-encode even if up to date")
    p.add_argument("--jobs", type=int, default=os.cpu_count() or 4, help="parallel encoders")
    p.add_argument("--verbose", "-v", action="store_true", help="list every skipped file")
    args = p.parse_args()

    start = time.time()
    bibles = sources.load_bibles(args.data)
    if args.bible:
        bibles = [b for b in bibles if b.id in args.bible]
    if not bibles:
        raise SystemExit(f"no Bibles found in {args.data}")
    books = {b.strip().upper() for b in args.books.split(",")} if args.books else None

    print("Sources")
    for b in bibles:
        n_ch = sum(len(c) for c in b.chapters.values())
        print(f"  {b.id}: {b.layout}, {len(b.books)} books, {n_ch} chapters, {len(b.issues)} notes")
        for issue in b.issues if args.verbose else b.issues[:20]:
            print(f"    - {issue}")
        if not args.verbose and len(b.issues) > 20:
            print(f"    … {len(b.issues) - 20} more (use -v)")

    built = []
    print("Audio")
    for b in bibles:
        audio_out = args.out / b.id / "audio"
        if args.no_audio:
            meta = audio.load_existing(b, audio_out)
            print(f"  {b.id}: {len(meta)} chapters already encoded")
        else:
            audio.encode_bible(b, audio_out, args.jobs, books, args.force)
            meta = audio.load_existing(b, audio_out)
        built.append((b, meta))

    print("Pages")
    for b, _ in built:
        site.clean_pages(args.out, b.id)
    # Disabled Bibles: remove their pages so they aren't published. Encoded audio stays in
    # dist/<id>/audio as a cache (it is never uploaded without the Bible's manifest).
    for bible_id in sources.disabled_bibles(args.data):
        if (args.out / bible_id).exists():
            site.clean_pages(args.out, bible_id)
            print(f"  {bible_id}: disabled — pages removed (encoded audio kept as cache)")
    # Keep Bibles that exist in dist but weren't selected with --bible.
    if args.bible:
        others = [x for x in sources.load_bibles(args.data) if x.id not in args.bible]
        built += [(x, audio.load_existing(x, args.out / x.id / "audio")) for x in others]
        built.sort(key=lambda pair: pair[0].id)
    site.render_site(args.out, built)
    print(f"Done in {time.time() - start:.1f}s → {args.out}")


def serve_main() -> None:
    from .serve import serve

    p = argparse.ArgumentParser(description="Serve dist/ locally (with HTTP Range support).")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--dir", type=Path, default=ROOT / "dist")
    args = p.parse_args()
    serve(args.dir, args.host, args.port)
