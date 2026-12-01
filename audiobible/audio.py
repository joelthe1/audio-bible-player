"""Encode chapter audio (Opus/WebM + AAC/M4A) and compute verse timings.

Each chapter produces, under <out>/<bible>/audio/<book>/:
  <ch>.webm   Opus
  <ch>.m4a    AAC
  <ch>.json   {"key", "duration", "verses": [[verse, start_seconds], ...] | null}

The JSON doubles as a cache record: if its "key" matches the hash of the
inputs and settings, the chapter is skipped.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import cache
from pathlib import Path

from .sources import Bible, Chapter

SAMPLE_RATE = 48_000          # Opus native rate; verse clips are decoded to this
BYTES_PER_SAMPLE = 2          # s16le mono
OPUS_BITRATE = "32k"
AAC_BITRATE = "56k"
SETTINGS_VERSION = 1          # bump to force re-encoding everything


@cache
def aac_encoder() -> str:
    out = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
    return "aac_at" if " aac_at " in out else "aac"


def _output_args(base: Path) -> list[str]:
    return [
        "-map_metadata", "-1", "-ac", "1",
        "-c:a", "libopus", "-b:a", OPUS_BITRATE, "-f", "webm", f"{base}.webm.tmp",
        "-map_metadata", "-1", "-ac", "1",
        "-c:a", aac_encoder(), "-b:a", AAC_BITRATE, "-movflags", "+faststart", "-f", "mp4", f"{base}.m4a.tmp",
    ]


def _chapter_key(bible: Bible, ch: Chapter) -> str:
    h = hashlib.sha256()
    h.update(json.dumps([SETTINGS_VERSION, OPUS_BITRATE, AAC_BITRATE, aac_encoder(), bible.verse_gap]).encode())
    for f in ch.files:
        st = f.stat()
        h.update(f"{f.name}:{st.st_size}:{st.st_mtime_ns}\n".encode())
    return h.hexdigest()[:16]


def _run(cmd: list[str], data: bytes | None = None) -> bytes:
    proc = subprocess.run(cmd, input=data, capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError(f"{' '.join(map(str, cmd[:6]))} …\n{proc.stderr.decode(errors='replace')[-2000:]}")
    return proc.stdout


def _decode_pcm(path: Path) -> bytes:
    return _run([
        "ffmpeg", "-v", "error", "-i", str(path),
        "-f", "s16le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-",
    ])


def _probe_duration(path: Path) -> float:
    out = _run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", str(path),
    ])
    return float(out.strip())


def _finalize(base: Path) -> None:
    for ext in ("webm", "m4a"):
        os.replace(f"{base}.{ext}.tmp", f"{base}.{ext}")


def encode_chapter(bible: Bible, ch: Chapter, out_dir: Path, force: bool = False) -> tuple[dict, bool]:
    """Returns (metadata, was_encoded)."""
    base = out_dir / ch.book.lower() / str(ch.number)
    meta_path = base.with_suffix(".json")
    key = _chapter_key(bible, ch)
    if not force and meta_path.exists() and base.with_suffix(".webm").exists() and base.with_suffix(".m4a").exists():
        meta = json.loads(meta_path.read_text())
        if meta.get("key") == key:
            return meta, False

    base.parent.mkdir(parents=True, exist_ok=True)
    if ch.verses is not None:
        # Decode each verse clip, join with silence, remember where each verse starts.
        gap = b"\0" * (int(bible.verse_gap * SAMPLE_RATE) * BYTES_PER_SAMPLE)
        pcm = bytearray()
        verses = []
        for i, (v, f) in enumerate(zip(ch.verses, ch.files)):
            if i:
                pcm += gap
            verses.append([v, round(len(pcm) / BYTES_PER_SAMPLE / SAMPLE_RATE, 3)])
            pcm += _decode_pcm(f)
        _run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ac", "1", "-ar", str(SAMPLE_RATE),
              "-i", "-", *_output_args(base)], bytes(pcm))
        duration = round(len(pcm) / BYTES_PER_SAMPLE / SAMPLE_RATE, 3)
    else:
        _run(["ffmpeg", "-v", "error", "-y", "-i", str(ch.files[0]), *_output_args(base)])
        duration = round(_probe_duration(Path(f"{base}.m4a.tmp")), 3)
        verses = None

    _finalize(base)
    meta = {"key": key, "duration": duration, "verses": verses}
    meta_path.write_text(json.dumps(meta, separators=(",", ":")))
    return meta, True


def encode_bible(bible: Bible, out_dir: Path, jobs: int, books: set[str] | None = None,
                 force: bool = False) -> dict[tuple[str, int], dict]:
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise SystemExit("ffmpeg/ffprobe not found on PATH")
    todo = [
        ch for book in bible.books if not books or book in books
        for ch in bible.chapters[book].values()
    ]
    results: dict[tuple[str, int], dict] = {}
    encoded = failed = 0
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        futures = {pool.submit(encode_chapter, bible, ch, out_dir, force): ch for ch in todo}
        for i, fut in enumerate(as_completed(futures), 1):
            ch = futures[fut]
            try:
                meta, did = fut.result()
                results[(ch.book, ch.number)] = meta
                encoded += did
                if did:
                    print(f"  [{i}/{len(todo)}] {bible.id} {ch.book} {ch.number} ({meta['duration']:.0f}s)", flush=True)
            except Exception as e:  # keep going; report at the end
                failed += 1
                print(f"  ! {bible.id} {ch.book} {ch.number}: {e}", flush=True)
    print(f"  {bible.id}: {encoded} encoded, {len(results) - encoded} up to date, {failed} failed")
    return results


def load_existing(bible: Bible, out_dir: Path) -> dict[tuple[str, int], dict]:
    """Metadata for chapters already encoded (used with --no-audio)."""
    results = {}
    for book in bible.books:
        for ch in bible.chapters[book].values():
            p = out_dir / book.lower() / f"{ch.number}.json"
            if p.exists():
                results[(book, ch.number)] = json.loads(p.read_text())
    return results
