import { H_OFFLINE } from "./shared";
import type { BibleManifest, ChapterData } from "./types";

/** Fetches and caches page HTML (used for in-page navigation, prefetching and autoplay). */
const cache = new Map<string, Promise<string>>();

export function fetchPage(url: string): Promise<string> {
  const key = new URL(url, location.href).pathname;
  let p = cache.get(key);
  if (!p) {
    p = fetch(key, { credentials: "same-origin" }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${key}`);
      // Don't remember the offline fallback page; try the network again next time.
      if (r.headers.get(H_OFFLINE)) queueMicrotask(() => cache.delete(key));
      return r.text();
    });
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

export function readChapterData(root: ParentNode): ChapterData | null {
  const el = root.querySelector<HTMLScriptElement>("script.chapter-data");
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as ChapterData;
  } catch {
    return null;
  }
}

export async function chapterDataFor(url: string): Promise<ChapterData | null> {
  return readChapterData(parse(await fetchPage(url)));
}

const manifests = new Map<string, Promise<BibleManifest>>();

export function bibleManifest(bibleId: string): Promise<BibleManifest> {
  let p = manifests.get(bibleId);
  if (!p) {
    p = fetch(`/${bibleId}/manifest.json`).then((r) => {
      if (!r.ok) throw new Error(`${r.status} manifest ${bibleId}`);
      return r.json() as Promise<BibleManifest>;
    });
    p.catch(() => manifests.delete(bibleId));
    manifests.set(bibleId, p);
  }
  return p;
}
