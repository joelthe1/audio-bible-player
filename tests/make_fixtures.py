"""Generate a tiny test dataset and build it into tests/.work/dist.

Alpha: verse-files layout (Opus/WebM clips named .mp3, like the real Osti data).
Beta:  chapter-files layout (real MP3).
Gamma: disabled (must not appear in the build).
"""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORK = HERE / ".work"
DATA = WORK / "data"


def tone(path: Path, seconds: float, freq: int, codec: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
        "-i", f"sine=frequency={freq}:duration={seconds}:sample_rate=48000",
        "-ac", "1", *codec, str(path),
    ], check=True)


def main() -> None:
    if DATA.exists():
        shutil.rmtree(DATA)
    alpha = DATA / "Alpha"
    beta = DATA / "Beta"
    # Alpha: 2JN (3 verses), 3JN (3 verses), JUD (2 verses); each verse 2 s.
    for book, verses in (("2JN", 3), ("3JN", 3), ("JUD", 2)):
        for v in range(1, verses + 1):
            tone(alpha / book / "1" / f"1_{v}.mp3", 2, 300 + 100 * v, ["-c:a", "libopus", "-f", "webm"])
    (alpha / "bible.json").write_text(json.dumps({"name": "Alpha", "layout": "verse-files", "verseGap": 0.3}))
    # Beta: one 4 s chapter each.
    for i, book in enumerate(("2JN", "3JN", "JUD")):
        tone(beta / f"{book}_001.mp3", 4, 400 + 50 * i, ["-c:a", "libmp3lame", "-b:a", "64k"])
    (beta / "bible.json").write_text(json.dumps({"name": "Beta", "layout": "chapter-files", "bookNames": "ne"}))

    # Gamma: present in data/ but disabled — must not be published.
    tone(DATA / "Gamma" / "JUD_001.mp3", 2, 500, ["-c:a", "libmp3lame", "-b:a", "64k"])
    (DATA / "Gamma" / "bible.json").write_text(json.dumps({"name": "Gamma", "enabled": False}))

    # Analytics enabled for host "localhost" only (tests visit 127.0.0.1 by default).
    site_json = WORK / "site.json"
    site_json.write_text(json.dumps({"host": "localhost", "cloudflareAnalyticsToken": "test-token"}))

    subprocess.run(["uv", "run", "build", "--data", str(DATA), "--out", str(WORK / "dist")],
                   check=True, stdout=sys.stderr, env={**os.environ, "AB_SITE_JSON": str(site_json)})


if __name__ == "__main__":
    main()
