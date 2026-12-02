import { loadAnalytics } from "./analytics";
import { bindBiblePage, bindDownloadButton, isOffline, markTiles, onConnectivity } from "./dlui";
import { downloads } from "./downloads";
import { fetchPage, parse, readChapterData } from "./pages";
import { Player } from "./player";
import { bindStoragePage } from "./storage";
import type { ChapterData } from "./types";

const player = new Player(document.getElementById("player")!);
let unbindPage: (() => void) | null = null;

// ---- page enhancement --------------------------------------------------

function bindPage(): void {
  unbindPage?.();
  unbindPage = null;
  const main = document.getElementById("main")!;
  const cleanups: (() => void)[] = [];
  unbindPage = () => cleanups.forEach((fn) => fn());

  // Bible page: open the book named in the hash (e.g. /osti/#mat).
  const id = decodeURIComponent(location.hash.slice(1));
  const details = id ? document.getElementById(id) : null;
  if (details instanceof HTMLDetailsElement) {
    details.open = true;
    details.scrollIntoView({ block: "start" });
  }

  const data = readChapterData(main);
  if (data) cleanups.push(bindChapter(main, data));
  cleanups.push(bindStoragePage(main));
  let alive = true;
  cleanups.push(() => { alive = false; });
  bindBiblePage(main).then((fn) => (alive ? cleanups.push(fn) : fn()));
}

function bindChapter(main: HTMLElement, data: ChapterData): () => void {
  // Replace the no-JS fallback with the shared player.
  main.querySelector("audio.native-audio")?.remove();
  const big = main.querySelector<HTMLButtonElement>("[data-action=play-chapter]")!;
  big.hidden = false;
  const verseLinks = new Map<number, HTMLAnchorElement>();
  main.querySelectorAll<HTMLAnchorElement>("a[data-verse]").forEach((a) => verseLinks.set(Number(a.dataset.verse), a));

  const verseStart = (v: number) => data.verses?.find(([n]) => n === v)?.[1];
  const hashVerse = () => {
    const m = /^#v(\d+)$/.exec(location.hash);
    return m ? Number(m[1]) : null;
  };

  const unavailable = () => isOffline() && !downloads.has(data.url) && player.current?.id !== data.id;
  const note = main.querySelector<HTMLElement>(".offline-note");

  big.addEventListener("click", () => {
    if (player.current?.id === data.id) return player.toggle();
    if (unavailable()) return;
    const hv = hashVerse();
    player.load(data, { autoplay: true, start: hv !== null ? verseStart(hv) : undefined });
  });

  main.querySelector(".verse-grid")?.addEventListener("click", (e) => {
    const a = (e.target as Element).closest<HTMLAnchorElement>("a[data-verse]");
    if (!a) return;
    e.preventDefault();
    const v = Number(a.dataset.verse);
    history.replaceState(history.state, "", `#v${v}`);
    if (player.current?.id === data.id) player.playVerse(v);
    else if (!unavailable()) player.load(data, { autoplay: true, start: verseStart(v) });
  });

  const dlBtn = main.querySelector<HTMLButtonElement>('button[data-dl="chapter"]');
  const unbindDl = dlBtn ? bindDownloadButton(dlBtn, [data]) : () => {};
  const navLinks = [...main.querySelectorAll<HTMLAnchorElement>(".chapter-nav a")];

  let marked: HTMLAnchorElement | undefined;
  const render = () => {
    const mine = player.current?.id === data.id;
    const playing = mine && player.playing;
    big.querySelector("use")!.setAttribute("href", playing ? "#i-pause" : "#i-play");
    const bar = document.getElementById("player")!;
    big.setAttribute("aria-label", (playing ? bar.dataset.tPause : bar.dataset.tPlay) ?? "");
    big.classList.toggle("playing", playing);
    const off = unavailable();
    big.setAttribute("aria-disabled", String(off));
    if (note) note.hidden = !off;
    markTiles(navLinks);

    const v = mine ? player.currentVerse() : hashVerse();
    const link = v !== null ? verseLinks.get(v) : undefined;
    if (link !== marked) {
      marked?.removeAttribute("aria-current");
      link?.setAttribute("aria-current", "true");
      marked = link;
      if (link && mine && player.playing) keepVisible(link);
    }
  };
  render();

  // Warm the cache for the next chapter's page.
  if (data.next) setTimeout(() => fetchPage(data.next!).catch(() => {}), 1500);

  const unsubs = [player.subscribe(render), downloads.subscribe(render), onConnectivity(render)];
  return () => {
    unsubs.forEach((fn) => fn());
    unbindDl();
  };
}

/** Scroll the element into view only if it's off-screen (or hidden by the player bar). */
function keepVisible(el: Element): void {
  const r = el.getBoundingClientRect();
  const barTop = document.getElementById("player")!.getBoundingClientRect().top || innerHeight;
  if (r.top < 0 || r.bottom > barTop) {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }
}

// ---- in-page navigation (keeps audio playing across pages) -------------

async function navigate(url: URL, push: boolean): Promise<void> {
  try {
    const doc = parse(await fetchPage(url.href));
    const newMain = doc.getElementById("main");
    if (!newMain) throw new Error("no <main>");
    if (push) {
      history.replaceState({ scroll: scrollY }, "");
      history.pushState({}, "", url.href);
    }
    document.title = doc.title;
    document.documentElement.lang = doc.documentElement.lang;
    document.querySelector(".site-header")!.replaceWith(doc.querySelector(".site-header")!);
    document.getElementById("main")!.replaceWith(newMain);
    bindPage();
    const scroll = (history.state as { scroll?: number } | null)?.scroll;
    if (!push && scroll !== undefined) scrollTo(0, scroll);
    else if (!url.hash) scrollTo(0, 0);
    else document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView({ block: "center" });
    newMain.focus({ preventScroll: true });
  } catch {
    location.href = url.href;
  }
}

document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element).closest?.("a");
  if (!a || a.target || a.hasAttribute("download")) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || /\.[a-z0-9]+$/i.test(url.pathname)) return;
  if (url.pathname === location.pathname && url.search === location.search) {
    if (url.hash) return; // let the browser handle same-page anchors
  }
  e.preventDefault();
  navigate(url, true);
});

addEventListener("popstate", () => navigate(new URL(location.href), false));
addEventListener("hashchange", bindPage);
history.scrollRestoration = "manual";
addEventListener("pagehide", () => player.flush());
document.addEventListener("visibilitychange", () => document.hidden && player.flush());

// When playback rolls into the next chapter, follow it if we're looking at the previous one.
player.onAdvance = (from, to) => {
  const current = readChapterData(document.getElementById("main")!);
  if (current?.id === from.id) navigate(new URL(to.url, location.href), true);
};

// ---- keyboard --------------------------------------------------------------

document.addEventListener("keydown", (e) => {
  if (!player.current || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target as HTMLElement;
  if (t.closest("input, textarea, select, [contenteditable]")) return;
  const onControl = !!t.closest("button, a, summary");
  switch (e.key) {
    case " ":
      if (onControl) return;
      player.toggle();
      break;
    case "ArrowLeft":
      player.seekBy(-10);
      break;
    case "ArrowRight":
      player.seekBy(10);
      break;
    default:
      return;
  }
  e.preventDefault();
});

// ---- offline ---------------------------------------------------------------

const updateConnectivity = () => document.body.classList.toggle("is-offline", isOffline());
onConnectivity(updateConnectivity);
updateConnectivity();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("service worker", e));
}

// Keep downloaded chapters up to date (after the page has settled).
const sync = () => setTimeout(() => downloads.sync().catch((e) => console.warn("sync", e)), 2000);
addEventListener("online", sync);

// ---- start -----------------------------------------------------------------

player.restore();
bindPage();
sync();
loadAnalytics();
