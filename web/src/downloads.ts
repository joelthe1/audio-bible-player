/**
 * Download manager: saves chapter audio + page into Cache Storage for offline use.
 *
 * The caches are the source of truth: a chapter counts as downloaded when its page is in
 * PAGES_CACHE (written last, after its audio). Each stored page carries headers pointing
 * to its audio URL, size and build id, used for removal, storage totals and updates.
 */
import { bibleManifest } from "./pages";
import { AUDIO_CACHE, H_AUDIO, H_BUILD, H_SIZE, PAGES_CACHE } from "./shared";
import type { Downloadable } from "./types";
import { abs, audioFormat, buildId } from "./util";

const CONCURRENCY = 2;

export type Status = "none" | "queued" | "loading" | "done";

interface Job {
  item: Downloadable;
  loaded: number;
  abort: AbortController;
}

type Listener = () => void;

class Downloads {
  /** Page paths of downloaded chapters. */
  readonly saved = new Set<string>();
  readonly ready: Promise<void>;
  private queue: Job[] = [];
  private active = new Map<string, Job>();
  private listeners = new Set<Listener>();
  private emitScheduled = false;
  private persistRequested = false;
  readonly supported = "caches" in window;

  constructor() {
    this.ready = this.supported ? this.load() : Promise.resolve();
  }

  private async load(): Promise<void> {
    const cache = await caches.open(PAGES_CACHE);
    for (const req of await cache.keys()) this.saved.add(new URL(req.url).pathname);
    this.emit();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Coalesce UI updates to one per frame. */
  private emit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    requestAnimationFrame(() => {
      this.emitScheduled = false;
      for (const fn of this.listeners) fn();
    });
  }

  has(url: string): boolean {
    return this.saved.has(url);
  }

  status(url: string): Status {
    if (this.active.has(url)) return "loading";
    if (this.queue.some((j) => j.item.url === url)) return "queued";
    return this.saved.has(url) ? "done" : "none";
  }

  /** Bytes downloaded so far for an in-progress chapter. */
  loaded(url: string): number {
    return this.active.get(url)?.loaded ?? 0;
  }

  sizeOf(item: Downloadable): number {
    return item.size[audioFormat()];
  }

  /** Progress over a set of chapters: [doneBytes, totalBytes, busy]. */
  progress(items: Downloadable[]): { done: number; total: number; busy: boolean; saved: number } {
    let done = 0, total = 0, saved = 0, busy = false;
    for (const it of items) {
      const size = this.sizeOf(it);
      total += size;
      const st = this.status(it.url);
      if (st === "done") { done += size; saved++; }
      else if (st === "loading") { done += Math.min(this.loaded(it.url), size); busy = true; }
      else if (st === "queued") busy = true;
    }
    return { done, total, busy, saved };
  }

  enqueue(items: Downloadable[], force = false): void {
    if (!this.supported) return;
    this.requestPersistence();
    for (const item of items) {
      if (!force && this.saved.has(item.url)) continue;
      if (this.active.has(item.url) || this.queue.some((j) => j.item.url === item.url)) continue;
      this.queue.push({ item, loaded: 0, abort: new AbortController() });
    }
    this.pump();
    this.emit();
  }

  cancel(urls: Iterable<string>): void {
    const set = new Set(urls);
    this.queue = this.queue.filter((j) => !set.has(j.item.url));
    for (const url of set) this.active.get(url)?.abort.abort();
    this.emit();
  }

  async remove(urls: Iterable<string>): Promise<void> {
    const list = [...urls];
    this.cancel(list);
    const [pages, audio] = await Promise.all([caches.open(PAGES_CACHE), caches.open(AUDIO_CACHE)]);
    await Promise.all(list.map(async (url) => {
      const res = await pages.match(abs(url));
      const audioUrl = res?.headers.get(H_AUDIO);
      await pages.delete(abs(url));
      if (audioUrl) await audio.delete(abs(audioUrl));
      this.saved.delete(url);
    }));
    this.emit();
  }

  async removeAll(): Promise<void> {
    this.cancel([...this.active.keys(), ...this.queue.map((j) => j.item.url)]);
    await Promise.all([caches.delete(PAGES_CACHE), caches.delete(AUDIO_CACHE)]);
    this.saved.clear();
    this.emit();
  }

  /** Total bytes of downloaded audio, grouped by Bible id and book slug. */
  async usage(): Promise<Map<string, Map<string, { count: number; bytes: number; urls: string[] }>>> {
    const out = new Map<string, Map<string, { count: number; bytes: number; urls: string[] }>>();
    const pages = await caches.open(PAGES_CACHE);
    for (const req of await pages.keys()) {
      const path = new URL(req.url).pathname;
      const [bible, book] = path.split("/").filter(Boolean);
      const res = await pages.match(req);
      const bytes = Number(res?.headers.get(H_SIZE) ?? 0);
      const books = out.get(bible) ?? new Map();
      out.set(bible, books);
      const entry = books.get(book) ?? { count: 0, bytes: 0, urls: [] };
      entry.count++;
      entry.bytes += bytes;
      entry.urls.push(path);
      books.set(book, entry);
    }
    return out;
  }

  private requestPersistence(): void {
    if (this.persistRequested) return;
    this.persistRequested = true;
    // Never awaited: Firefox shows a permission prompt that may stay unanswered.
    navigator.storage?.persist?.().catch(() => {});
  }

  private pump(): void {
    while (this.active.size < CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()!;
      this.active.set(job.item.url, job);
      this.run(job)
        .catch((e) => {
          if (!job.abort.signal.aborted) console.warn("download failed", job.item.url, e);
        })
        .finally(() => {
          this.active.delete(job.item.url);
          this.emit();
          this.pump();
        });
    }
  }

  private async run(job: Job): Promise<void> {
    const { item, abort } = job;
    const fmt = audioFormat();
    const audioUrl = item.audio[fmt];
    const signal = abort.signal;

    // Audio, with progress.
    const res = await fetch(audioUrl, { signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      job.loaded += value.byteLength;
      this.emit();
    }
    const type = res.headers.get("content-type") ?? (fmt === "webm" ? "audio/webm" : "audio/mp4");
    const blob = new Blob(chunks as BlobPart[], { type });

    // Page.
    const pageRes = await fetch(item.url, { signal, cache: "no-store" });
    if (!pageRes.ok) throw new Error(`HTTP ${pageRes.status} page`);
    const html = await pageRes.text();
    if (signal.aborted) throw new Error("aborted");

    const [pages, audio] = await Promise.all([caches.open(PAGES_CACHE), caches.open(AUDIO_CACHE)]);
    const previous = (await pages.match(abs(item.url)))?.headers.get(H_AUDIO);
    await audio.put(abs(audioUrl), new Response(blob, {
      headers: { "Content-Type": type, "Content-Length": String(blob.size) },
    }));
    await pages.put(abs(item.url), new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        [H_AUDIO]: audioUrl,
        [H_SIZE]: String(blob.size),
        [H_BUILD]: buildId(),
      },
    }));
    if (previous && previous !== audioUrl) await audio.delete(abs(previous));
    this.saved.add(item.url);
  }

  /**
   * Keep downloads current: re-download chapters whose audio changed, refresh pages from
   * older builds, and drop audio no longer referenced by any page.
   */
  async sync(): Promise<void> {
    if (!this.supported || !navigator.onLine) return;
    await this.ready;
    const pages = await caches.open(PAGES_CACHE);
    const audio = await caches.open(AUDIO_CACHE);
    const build = buildId();
    const referenced = new Set<string>();
    const stale: Downloadable[] = [];
    const byBible = new Map<string, string[]>();
    for (const path of this.saved) {
      const bible = path.split("/")[1];
      byBible.set(bible, [...(byBible.get(bible) ?? []), path]);
    }

    for (const [bibleId, paths] of byBible) {
      const manifest = await bibleManifest(bibleId).catch(() => null);
      if (!manifest) continue;
      const chapters = new Map<string, Downloadable>();
      for (const b of manifest.books) for (const c of b.chapters) chapters.set(c.url, c);

      for (const path of paths) {
        const res = await pages.match(abs(path));
        const stored = res?.headers.get(H_AUDIO) ?? "";
        if (stored) referenced.add(abs(stored));
        const current = chapters.get(path);
        if (!current) continue;
        const fmt = stored.includes(".m4a") ? "m4a" : "webm";
        if (stored !== current.audio[fmt] || !(await audio.match(abs(stored)))) {
          stale.push(current);
        } else if (res?.headers.get(H_BUILD) !== build) {
          await this.refreshPage(path, res!).catch(() => {});
        }
      }
    }

    for (const req of await audio.keys()) {
      if (!referenced.has(req.url)) await audio.delete(req);
    }
    if (stale.length) this.enqueue(stale, true);
  }

  private async refreshPage(path: string, old: Response): Promise<void> {
    const res = await fetch(path, { cache: "no-store" });
    if (!res.ok) return;
    const headers = new Headers(old.headers);
    headers.set(H_BUILD, buildId());
    await (await caches.open(PAGES_CACHE)).put(abs(path), new Response(await res.text(), { headers }));
  }
}

export const downloads = new Downloads();
