"""Upload encoded audio from dist/ to the R2 bucket used by the Worker.

    uv run r2-sync             # upload new/changed audio to Cloudflare
    uv run r2-sync --local     # same, into wrangler's local R2 (for `npm run cf:dev`)
    uv run r2-sync --prune     # also delete objects whose audio no longer exists locally

Only changed files are uploaded: a state file (.r2-state/<remote|local>.json) records the
encode key and size of every uploaded object.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TYPES = {".webm": "audio/webm", ".m4a": "audio/mp4"}
CACHE_CONTROL = "public, max-age=31536000, immutable"


def bucket_name() -> str:
    text = (ROOT / "wrangler.jsonc").read_text()
    text = re.sub(r"^\s*//.*$", "", text, flags=re.M)
    return json.loads(text)["r2_buckets"][0]["bucket_name"]


def local_objects(dist: Path) -> dict[str, tuple[Path, str]]:
    """object key → (file, version)"""
    out = {}
    # Only Bibles that are part of the current build (they have a manifest.json).
    published = {m.parent.name for m in dist.glob("*/manifest.json")}
    for record in sorted(dist.glob("*/audio/*/*.json")):
        if record.parts[-4] not in published:
            continue
        meta = json.loads(record.read_text())
        for ext in TYPES:
            f = record.with_suffix(ext)
            if f.exists():
                key = f.relative_to(dist).as_posix()
                out[key] = (f, f"{meta['key']}:{f.stat().st_size}")
    return out


def wrangler(*args: str) -> None:
    exe = ROOT / "node_modules" / ".bin" / "wrangler"
    if not exe.exists():
        raise SystemExit("wrangler not found — run `npm install`")
    last = None
    for _ in range(3):
        proc = subprocess.run([str(exe), *args], capture_output=True, text=True, cwd=ROOT)
        if proc.returncode == 0:
            return
        last = proc.stderr.strip() or proc.stdout.strip()
    raise RuntimeError(last)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--dist", type=Path, default=ROOT / "dist")
    p.add_argument("--local", action="store_true", help="use wrangler's local R2 instead of Cloudflare")
    p.add_argument("--prune", action="store_true", help="delete uploaded objects that no longer exist locally")
    p.add_argument("--jobs", type=int, default=8)
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args()

    target = "local" if args.local else "remote"
    state_path = ROOT / ".r2-state" / f"{target}.json"
    state: dict[str, str] = json.loads(state_path.read_text()) if state_path.exists() else {}
    bucket = bucket_name()
    objects = local_objects(args.dist)
    todo = [(k, f, v) for k, (f, v) in objects.items() if state.get(k) != v]
    stale = [k for k in state if k not in objects] if args.prune else []
    size = sum(f.stat().st_size for _, f, _ in todo)
    print(f"R2 {target} bucket '{bucket}': {len(objects)} objects, {len(todo)} to upload "
          f"({size / 1e6:.0f} MB), {len(stale)} to delete")
    if args.dry_run or (not todo and not stale):
        return

    lock = threading.Lock()
    flag = f"--{target}"

    def save() -> None:
        state_path.parent.mkdir(exist_ok=True)
        tmp = state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=0, sort_keys=True))
        tmp.replace(state_path)

    def upload(key: str, f: Path, version: str) -> str:
        wrangler("r2", "object", "put", f"{bucket}/{key}", "--file", str(f),
                 "--content-type", TYPES[f.suffix], "--cache-control", CACHE_CONTROL, flag)
        with lock:
            state[key] = version
        return key

    def delete(key: str) -> str:
        wrangler("r2", "object", "delete", f"{bucket}/{key}", flag)
        with lock:
            state.pop(key, None)
        return key

    failed = 0
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        futures = [pool.submit(upload, *t) for t in todo] + [pool.submit(delete, k) for k in stale]
        for i, fut in enumerate(as_completed(futures), 1):
            try:
                key = fut.result()
                print(f"  [{i}/{len(futures)}] {key}", flush=True)
            except Exception as e:
                failed += 1
                print(f"  ! {e}", flush=True)
            if i % 25 == 0:
                with lock:
                    save()
    save()
    print(f"Done: {len(futures) - failed} ok, {failed} failed")
    if failed:
        raise SystemExit(1)
