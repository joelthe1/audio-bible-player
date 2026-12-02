"""Discover audio Bibles under data/ and normalize them into a common model.

Supported layouts (set "layout" in data/<Bible>/bible.json, or auto-detected):

  verse-files    <BOOK>/<chapter>/<chapter>_<verse>.<ext>   one clip per verse
  chapter-files  <BOOK>_<chapter>.<ext>                      one file per chapter
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from . import canon

AUDIO_EXTS = {".mp3", ".webm", ".ogg", ".opus", ".m4a", ".aac", ".wav", ".flac"}
VERSE_FILE = re.compile(r"^(\d+)_(\d+)$")
CHAPTER_FILE = re.compile(r"^([1-3]?[A-Z]{2,3})_(\d+)$")


@dataclass
class Chapter:
    book: str
    number: int
    files: list[Path]                 # verse clips in order, or a single chapter file
    verses: list[int] | None = None   # verse numbers matching `files` (verse-files only)


@dataclass
class Bible:
    id: str                 # URL slug, e.g. "osti"
    name: str
    root: Path
    layout: str
    book_names: str         # language code for book name table
    ui: str                 # interface language code
    verse_gap: float
    chapters: dict[str, dict[int, Chapter]] = field(default_factory=dict)
    issues: list[str] = field(default_factory=list)

    @property
    def books(self) -> list[str]:
        return sorted(self.chapters, key=lambda b: canon.ORDER[b])


def _config(root: Path) -> dict:
    cfg_path = root / "bible.json"
    return json.loads(cfg_path.read_text()) if cfg_path.exists() else {}


def _roots(data_dir: Path) -> list[Path]:
    return sorted(p for p in data_dir.iterdir() if p.is_dir() and not p.name.startswith("."))


def load_bibles(data_dir: Path) -> list[Bible]:
    """All enabled Bibles (set "enabled": false in bible.json to leave one out)."""
    return [load_bible(root) for root in _roots(data_dir) if _config(root).get("enabled", True)]


def disabled_bibles(data_dir: Path) -> list[str]:
    """URL ids of Bibles present in data/ but disabled."""
    return [_config(r).get("id", r.name.lower()) for r in _roots(data_dir) if not _config(r).get("enabled", True)]


def load_bible(root: Path) -> Bible:
    cfg = _config(root)
    bible = Bible(
        id=cfg.get("id", root.name.lower()),
        name=cfg.get("name", root.name),
        root=root,
        layout=cfg.get("layout") or _detect_layout(root),
        book_names=cfg.get("bookNames", "en"),
        ui=cfg.get("ui", "en"),
        verse_gap=float(cfg.get("verseGap", 0.3)),
    )
    if bible.layout == "verse-files":
        _scan_verse_files(bible)
    elif bible.layout == "chapter-files":
        _scan_chapter_files(bible)
    else:
        raise ValueError(f"{root}: unknown layout {bible.layout!r}")
    _validate(bible)
    return bible


def _detect_layout(root: Path) -> str:
    if any(p.is_dir() and p.name.upper() in canon.ORDER for p in root.iterdir()):
        return "verse-files"
    return "chapter-files"


def _is_audio(p: Path) -> bool:
    return p.is_file() and p.suffix.lower() in AUDIO_EXTS


def _scan_verse_files(bible: Bible) -> None:
    for book_dir in sorted(bible.root.iterdir()):
        if not book_dir.is_dir():
            continue
        book = book_dir.name.upper()
        if book not in canon.ORDER:
            bible.issues.append(f"skipped unknown book directory: {book_dir.name}")
            continue
        for ch_dir in sorted(book_dir.iterdir()):
            if not ch_dir.is_dir():
                if not ch_dir.name.startswith("."):
                    bible.issues.append(f"skipped: {ch_dir.relative_to(bible.root)}")
                continue
            if not ch_dir.name.isdigit():
                bible.issues.append(f"skipped non-numeric chapter dir: {ch_dir.relative_to(bible.root)}")
                continue
            ch = int(ch_dir.name)
            clips: dict[int, Path] = {}
            for f in ch_dir.iterdir():
                if f.name.startswith("."):
                    continue
                m = VERSE_FILE.match(f.stem)
                if not _is_audio(f) or not m:
                    bible.issues.append(f"skipped: {f.relative_to(bible.root)}")
                    continue
                if int(m.group(1)) != ch:
                    bible.issues.append(f"skipped (chapter mismatch): {f.relative_to(bible.root)}")
                    continue
                v = int(m.group(2))
                if v in clips:
                    bible.issues.append(f"duplicate verse, skipped: {f.relative_to(bible.root)}")
                    continue
                clips[v] = f
            if not clips:
                continue
            verses = sorted(clips)
            bible.chapters.setdefault(book, {})[ch] = Chapter(
                book, ch, [clips[v] for v in verses], verses
            )


def _scan_chapter_files(bible: Bible) -> None:
    for f in sorted(bible.root.iterdir()):
        if f.name.startswith(".") or f.name == "bible.json":
            continue
        m = CHAPTER_FILE.match(f.stem.upper())
        if not _is_audio(f) or not m or m.group(1) not in canon.ORDER:
            bible.issues.append(f"skipped: {f.name}")
            continue
        book, ch = m.group(1), int(m.group(2))
        if ch in bible.chapters.get(book, {}):
            bible.issues.append(f"duplicate chapter, skipped: {f.name}")
            continue
        bible.chapters.setdefault(book, {})[ch] = Chapter(book, ch, [f])


def _validate(bible: Bible) -> None:
    for book in bible.books:
        chapters = bible.chapters[book]
        expected = canon.CHAPTERS[book]
        missing = [c for c in range(1, expected + 1) if c not in chapters]
        extra = [c for c in chapters if c > expected]
        if missing:
            bible.issues.append(f"{book}: missing chapters {_ranges(missing)}")
        if extra:
            bible.issues.append(f"{book}: unexpected chapters {_ranges(extra)}")
        for ch in chapters.values():
            if ch.verses:
                gaps = sorted(set(range(1, ch.verses[-1] + 1)) - set(ch.verses))
                if gaps:
                    bible.issues.append(f"{book} {ch.number}: missing verses {_ranges(gaps)}")


def _ranges(nums: list[int]) -> str:
    out, start, prev = [], None, None
    for n in sorted(nums):
        if start is None:
            start = prev = n
        elif n == prev + 1:
            prev = n
        else:
            out.append(f"{start}" if start == prev else f"{start}-{prev}")
            start = prev = n
    if start is not None:
        out.append(f"{start}" if start == prev else f"{start}-{prev}")
    return ", ".join(out)
