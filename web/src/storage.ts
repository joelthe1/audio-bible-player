/** /storage/ page: storage usage and downloaded books, with removal. */
import { downloads } from "./downloads";
import { bibleManifest } from "./pages";
import { formatBytes, t } from "./util";

export function bindStoragePage(root: HTMLElement): () => void {
  const box = root.querySelector<HTMLElement>("[data-storage]");
  if (!box) return () => {};
  const bibles: { id: string; name: string }[] = JSON.parse(
    root.querySelector(".bibles-data")?.textContent ?? "[]",
  );
  const list = box.querySelector<HTMLElement>(".storage-list")!;
  const empty = box.querySelector<HTMLElement>(".empty")!;
  const removeAll = box.querySelector<HTMLButtonElement>(".remove-all")!;

  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  box.querySelector<HTMLElement>(".ios-hint")!.hidden = !(ios && !standalone);

  let rendering = false, again = false;
  const render = async () => {
    if (rendering) { again = true; return; }
    rendering = true;
    try {
      await renderUsage(box);
      const usage = await downloads.usage();
      list.replaceChildren();
      for (const bible of bibles) {
        const books = usage.get(bible.id);
        if (!books?.size) continue;
        const manifest = await bibleManifest(bible.id).catch(() => null);
        const section = el("section", "storage-bible");
        const head = el("div", "storage-head");
        const h2 = el("h2");
        h2.textContent = bible.name;
        const allUrls = [...books.values()].flatMap((b) => b.urls);
        head.append(h2, removeButton(`${t("remove")}: ${bible.name}`, allUrls));
        const ul = el("ul", "storage-books");
        for (const b of manifest?.books ?? []) {
          const entry = books.get(b.slug);
          if (!entry) continue;
          const li = el("li");
          const name = el("span", "name");
          name.textContent = b.name;
          name.lang = b.lang;
          const meta = el("span", "meta");
          meta.textContent = `${entry.count}/${b.chapters.length} · ${formatBytes(entry.bytes)}`;
          li.append(name, meta, removeButton(`${t("remove")}: ${b.name}`, entry.urls));
          ul.append(li);
        }
        section.append(head, ul);
        list.append(section);
      }
      const any = list.childElementCount > 0;
      empty.hidden = any;
      removeAll.hidden = !any;
    } finally {
      rendering = false;
      if (again) { again = false; render(); }
    }
  };

  const onRemoveAll = async () => {
    if (confirm(t("confirm_remove"))) await downloads.removeAll();
  };
  removeAll.addEventListener("click", onRemoveAll);
  render();
  const unsub = downloads.subscribe(render);
  return () => {
    unsub();
    removeAll.removeEventListener("click", onRemoveAll);
  };
}

async function renderUsage(box: HTMLElement): Promise<void> {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const usage = box.querySelector<HTMLElement>(".usage")!;
  if (!est?.quota) return;
  const used = est.usage ?? 0;
  usage.hidden = false;
  usage.querySelector<HTMLElement>(".meter span")!.style.width = `${Math.min(100, (used / est.quota) * 100).toFixed(1)}%`;
  usage.querySelector(".usage-text")!.textContent =
    `${t("storage_used", { used: formatBytes(used) })} · ${t("storage_free", { free: formatBytes(est.quota - used) })}`;
}

function removeButton(label: string, urls: string[]): HTMLButtonElement {
  const btn = el("button", "icon-button") as HTMLButtonElement;
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.innerHTML = '<svg aria-hidden="true"><use href="#i-trash"/></svg>';
  btn.addEventListener("click", async () => {
    if (confirm(t("confirm_remove"))) await downloads.remove(urls);
  });
  return btn;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}
