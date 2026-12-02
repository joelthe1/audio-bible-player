/** Download buttons (chapter / book / whole Bible), book marks and offline hints. */
import { downloads } from "./downloads";
import { bibleManifest } from "./pages";
import type { Downloadable } from "./types";
import { formatBytes, t } from "./util";

type Kind = "chapter" | "book" | "bible";

export function isOffline(): boolean {
  return !navigator.onLine;
}

/** Wire up a download button. Returns an unsubscribe function. */
export function bindDownloadButton(btn: HTMLButtonElement, items: Downloadable[]): () => void {
  const kind = btn.dataset.dl as Kind;
  const sizeEl = btn.querySelector<HTMLElement>(".dl-size");
  const use = btn.querySelector(".dl-icon use")!;
  if (!downloads.supported || !items.length) return () => {};
  btn.hidden = false;

  const render = () => {
    const p = downloads.progress(items);
    const state = p.busy ? "loading" : p.saved === items.length ? "done" : "none";
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : 0;
    btn.dataset.state = state;
    btn.classList.toggle("partial", state === "none" && p.saved > 0);
    btn.style.setProperty("--p", String(state === "loading" ? pct : state === "done" ? 100 : 0));
    use.setAttribute("href", state === "loading" ? "#i-stop" : state === "done" ? "#i-check" : "#i-download");

    const remaining = formatBytes(p.total - p.done);
    let label: string;
    if (state === "loading") label = `${t("downloading", { percent: pct })} – ${t("cancel_download")}`;
    else if (state === "done") label = `${t("downloaded")} – ${t("remove_download")}`;
    else if (kind === "book") label = t("download_book", { size: remaining });
    else if (kind === "bible") label = t("download_bible", { size: remaining });
    else label = `${t("download")} (${remaining})`;
    btn.setAttribute("aria-label", label);
    btn.title = label;
    if (sizeEl) sizeEl.textContent = state === "loading" ? `${pct}%` : state === "done" ? formatBytes(p.total) : remaining;
  };

  const onClick = async () => {
    const p = downloads.progress(items);
    if (p.busy) {
      downloads.cancel(items.map((i) => i.url));
    } else if (p.saved === items.length) {
      if (confirm(t("confirm_remove"))) await downloads.remove(items.map((i) => i.url));
    } else {
      if (kind === "bible" && !confirm(t("confirm_download", { size: formatBytes(p.total - p.done) }))) return;
      downloads.enqueue(items);
    }
  };

  btn.addEventListener("click", onClick);
  render();
  const unsub = downloads.subscribe(render);
  return () => {
    unsub();
    btn.removeEventListener("click", onClick);
  };
}

/** Bible page: Bible + book buttons, book marks, chapter tile states. */
export async function bindBiblePage(root: HTMLElement): Promise<() => void> {
  const nav = root.querySelector<HTMLElement>("nav[data-bible]");
  if (!nav) return () => {};
  const bibleId = nav.dataset.bible!;
  const manifest = await bibleManifest(bibleId).catch(() => null);
  await downloads.ready;
  if (!manifest || !root.isConnected) return () => {};

  const cleanups: (() => void)[] = [];
  const all: Downloadable[] = [];
  const books = new Map<string, Downloadable[]>();
  for (const b of manifest.books) {
    books.set(b.code, b.chapters);
    all.push(...b.chapters);
  }

  const bibleBtn = root.querySelector<HTMLButtonElement>('button[data-dl="bible"]');
  if (bibleBtn) cleanups.push(bindDownloadButton(bibleBtn, all));
  root.querySelectorAll<HTMLButtonElement>('button[data-dl="book"]').forEach((btn) => {
    cleanups.push(bindDownloadButton(btn, books.get(btn.dataset.book!) ?? []));
  });

  const marks = [...root.querySelectorAll<HTMLElement>("[data-mark]")];
  const tiles = [...root.querySelectorAll<HTMLAnchorElement>(".chapter-grid a")];
  const render = () => {
    for (const m of marks) {
      const items = books.get(m.dataset.mark!) ?? [];
      const saved = items.filter((i) => downloads.has(i.url)).length;
      m.dataset.state = saved === 0 ? "none" : saved === items.length ? "done" : "partial";
      m.setAttribute("aria-label", saved === items.length && saved ? t("downloaded") : "");
    }
    markTiles(tiles);
  };
  render();
  cleanups.push(downloads.subscribe(render), onConnectivity(render));
  return () => cleanups.forEach((fn) => fn());
}

/** Mark chapter links as downloaded / unavailable offline. */
export function markTiles(links: HTMLAnchorElement[]): void {
  const offline = isOffline();
  for (const a of links) {
    const path = new URL(a.href).pathname;
    const saved = downloads.has(path);
    a.classList.toggle("saved", saved);
    a.classList.toggle("unavailable", offline && !saved);
  }
}

export function onConnectivity(fn: () => void): () => void {
  addEventListener("online", fn);
  addEventListener("offline", fn);
  return () => {
    removeEventListener("online", fn);
    removeEventListener("offline", fn);
  };
}
