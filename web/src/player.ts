import { chapterDataFor } from "./pages";
import type { ChapterData } from "./types";
import { audioFormat, setAudioFormat } from "./util";

const STORE_LAST = "ab:last";
const STORE_RATE = "ab:rate";
const SPEEDS = [1, 1.25, 1.5, 2, 0.75];
const SKIP = 10;
const RESTART_THRESHOLD = 1.5; // "previous verse" within this many seconds goes to the one before

type Listener = () => void;

export interface LoadOptions {
  start?: number;
  autoplay?: boolean;
}

/** Single audio element shared across in-page navigation, with a persistent control bar. */
export class Player {
  readonly audio = new Audio();
  current: ChapterData | null = null;

  private bar: HTMLElement;
  private el: Record<string, HTMLElement>;
  private seek: HTMLInputElement;
  private pendingStart: number | null = null;
  private triedFallback = false;
  private lastSaved = 0;
  private listeners = new Set<Listener>();
  /** Called when a chapter ends and the next one starts, so the view can follow. */
  onAdvance: ((from: ChapterData, to: ChapterData) => void) | null = null;

  constructor(bar: HTMLElement) {
    this.bar = bar;
    const q = <T extends HTMLElement>(sel: string) => bar.querySelector<T>(sel)!;
    this.el = {
      title: q("[data-role=title]"),
      current: q("[data-role=current]"),
      duration: q("[data-role=duration]"),
      verse: q("[data-role=verse]"),
      toggle: q("[data-action=toggle]"),
      speed: q("[data-action=speed]"),
      prev: q("[data-action=prev-verse]"),
      next: q("[data-action=next-verse]"),
    };
    this.seek = q<HTMLInputElement>("[data-role=seek]");
    this.audio.preload = "none";
    this.setRate(Number(localStorage.getItem(STORE_RATE)) || 1);
    this.bindControls();
    this.bindAudio();
    this.bindMediaSession();
  }

  // ---- public API -------------------------------------------------------

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get playing(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  load(data: ChapterData, opts: LoadOptions = {}): void {
    if (this.current?.id === data.id) {
      if (opts.start !== undefined) this.seekTo(opts.start);
      if (opts.autoplay) this.play();
      return;
    }
    this.current = data;
    this.triedFallback = false;
    this.pendingStart = opts.start && opts.start > 0 ? opts.start : null;
    this.audio.src = this.pickSource(data);
    this.audio.playbackRate = this.audio.defaultPlaybackRate;
    this.bar.hidden = false;
    document.body.classList.add("has-player");
    this.renderChapter();
    this.renderTime();
    this.updateMediaMetadata();
    this.save(true);
    if (opts.autoplay) this.play();
    this.emit();
  }

  play(): void {
    this.audio.play().catch(() => this.emit());
  }

  toggle(): void {
    this.playing ? this.audio.pause() : this.play();
  }

  /** Effective time, accounting for a not-yet-applied resume position. */
  get time(): number {
    return this.pendingStart ?? this.audio.currentTime;
  }

  get duration(): number {
    const d = this.audio.duration;
    return Number.isFinite(d) && d > 0 ? d : this.current?.duration ?? 0;
  }

  seekTo(t: number): void {
    t = Math.max(0, Math.min(t, this.duration || t));
    if (this.audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
      this.audio.currentTime = t;
    } else {
      this.pendingStart = t;
    }
    this.renderTime();
  }

  seekBy(delta: number): void {
    this.seekTo(this.time + delta);
  }

  /** Index into current.verses for time t, or -1. */
  verseIndex(t = this.time): number {
    const vs = this.current?.verses;
    if (!vs?.length) return -1;
    let lo = 0, hi = vs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (vs[mid][1] <= t + 0.05) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  currentVerse(): number | null {
    const i = this.verseIndex();
    return i >= 0 ? this.current!.verses![i][0] : null;
  }

  playVerse(verse: number): void {
    const v = this.current?.verses?.find(([n]) => n === verse);
    if (v) {
      this.seekTo(v[1]);
      this.play();
    }
  }

  prev(): void {
    const vs = this.current?.verses;
    if (!vs) return void this.goChapter("prev");
    const i = this.verseIndex();
    if (this.time - vs[i][1] > RESTART_THRESHOLD || i === 0) this.seekTo(vs[i][1]);
    else this.seekTo(vs[i - 1][1]);
  }

  next(): void {
    const vs = this.current?.verses;
    const i = this.verseIndex();
    if (vs && i + 1 < vs.length) this.seekTo(vs[i + 1][1]);
    else this.goChapter("next");
  }

  async goChapter(dir: "prev" | "next", autoplay = this.playing): Promise<boolean> {
    const from = this.current;
    const url = from?.[dir];
    if (!from || !url) return false;
    const data = await chapterDataFor(url).catch(() => null);
    if (!data || this.current !== from) return false;
    this.load(data, { autoplay });
    this.onAdvance?.(from, data);
    return true;
  }

  // ---- internals -------------------------------------------------------

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private pickSource(data: ChapterData): string {
    return data.audio[audioFormat()];
  }

  private setRate(rate: number): void {
    if (!SPEEDS.includes(rate)) rate = 1;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    this.el.speed.textContent = `${rate}×`;
    localStorage.setItem(STORE_RATE, String(rate));
  }

  private save(force = false): void {
    if (!this.current) return;
    const now = Date.now();
    if (!force && now - this.lastSaved < 3000) return;
    this.lastSaved = now;
    try {
      localStorage.setItem(STORE_LAST, JSON.stringify({ data: this.current, time: this.time }));
    } catch { /* storage full or disabled */ }
  }

  /** Persist position now (e.g. when the page is being hidden or closed). */
  flush(): void {
    this.save(true);
  }

  restore(): boolean {
    try {
      const raw = localStorage.getItem(STORE_LAST);
      if (!raw) return false;
      const { data, time } = JSON.parse(raw) as { data: ChapterData; time: number };
      if (!data?.audio) return false;
      this.load(data, { start: time });
      return true;
    } catch {
      return false;
    }
  }

  private bindControls(): void {
    this.bar.addEventListener("click", (e) => {
      const action = (e.target as Element).closest<HTMLElement>("[data-action]")?.dataset.action;
      switch (action) {
        case "toggle": return this.toggle();
        case "back": return this.seekBy(-SKIP);
        case "forward": return this.seekBy(SKIP);
        case "prev-verse": return this.prev();
        case "next-verse": return this.next();
        case "speed": {
          const i = SPEEDS.indexOf(this.audio.playbackRate);
          return this.setRate(SPEEDS[(i + 1) % SPEEDS.length]);
        }
      }
    });
    this.seek.addEventListener("input", () => this.seekTo(Number(this.seek.value)));
  }

  private bindAudio(): void {
    const a = this.audio;
    a.addEventListener("loadedmetadata", () => {
      if (this.pendingStart !== null) {
        a.currentTime = this.pendingStart;
        this.pendingStart = null;
      }
      this.renderTime();
    });
    a.addEventListener("timeupdate", () => {
      this.renderTime();
      this.save();
    });
    for (const ev of ["play", "pause", "playing"]) {
      a.addEventListener(ev, () => {
        this.renderState();
        this.save(true);
        this.emit();
      });
    }
    a.addEventListener("waiting", () => this.bar.classList.add("loading"));
    a.addEventListener("canplay", () => this.bar.classList.remove("loading"));
    a.addEventListener("ended", async () => {
      this.renderState();
      if (!(await this.goChapter("next", true))) this.emit();
    });
    a.addEventListener("playing", () => {
      // The AAC fallback worked: use AAC on this device from now on (also for downloads).
      if (this.triedFallback && a.src.includes(".m4a")) setAudioFormat("m4a");
    });
    a.addEventListener("error", () => {
      // If Opus failed despite canPlayType (and not just because we're offline), retry with AAC.
      if (this.current && !this.triedFallback && navigator.onLine && a.src.includes(".webm")) {
        this.triedFallback = true;
        const t = this.time;
        const wasPlaying = !a.paused;
        a.src = this.current.audio.m4a;
        this.pendingStart = t || null;
        if (wasPlaying) this.play();
      }
      this.bar.classList.remove("loading");
    });
  }

  private bindMediaSession(): void {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ }
    };
    set("play", () => this.play());
    set("pause", () => this.audio.pause());
    set("seekbackward", (d) => this.seekBy(-(d.seekOffset ?? SKIP)));
    set("seekforward", (d) => this.seekBy(d.seekOffset ?? SKIP));
    set("seekto", (d) => d.seekTime !== undefined && this.seekTo(d.seekTime));
    set("previoustrack", () => this.prev());
    set("nexttrack", () => this.next());
  }

  private updateMediaMetadata(): void {
    if (!("mediaSession" in navigator) || !this.current) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: this.current.title,
      artist: this.current.bible,
      album: this.current.bible,
    });
  }

  // ---- rendering --------------------------------------------------------

  private renderChapter(): void {
    const c = this.current!;
    this.el.title.textContent = c.title;
    (this.el.title.parentElement as HTMLAnchorElement).href = c.url;
    const hasVerses = !!c.verses?.length;
    const t = (k: string) => this.bar.dataset[k] ?? "";
    // Without verse timings, the skip buttons move between chapters.
    this.el.prev.setAttribute("aria-label", hasVerses ? t("tPrevVerse") : t("tPrevChapter"));
    this.el.next.setAttribute("aria-label", hasVerses ? t("tNextVerse") : t("tNextChapter"));
    this.el.prev.title = this.el.prev.getAttribute("aria-label")!;
    this.el.next.title = this.el.next.getAttribute("aria-label")!;
    this.el.verse.hidden = !hasVerses;
    this.renderState();
  }

  private lastVerse: number | null = null;

  private renderTime(): void {
    const t = this.time;
    const d = this.duration;
    this.seek.max = String(d);
    this.seek.value = String(t);
    this.seek.style.setProperty("--p", d ? `${(t / d) * 100}%` : "0%");
    this.seek.setAttribute("aria-valuetext", `${fmt(t)} / ${fmt(d)}`);
    this.el.current.textContent = fmt(t);
    this.el.duration.textContent = fmt(d);
    const v = this.currentVerse();
    if (v !== this.lastVerse) {
      this.lastVerse = v;
      this.el.verse.textContent = v !== null ? `:${v}` : "";
      this.emit();
    }
    if ("mediaSession" in navigator && d && navigator.mediaSession.setPositionState) {
      try {
        navigator.mediaSession.setPositionState({ duration: d, position: Math.min(t, d), playbackRate: this.audio.playbackRate });
      } catch { /* ignore */ }
    }
  }

  private renderState(): void {
    const playing = this.playing;
    const btn = this.el.toggle;
    btn.setAttribute("aria-label", (playing ? this.bar.dataset.tPause : this.bar.dataset.tPlay) ?? "");
    btn.querySelector("use")!.setAttribute("href", playing ? "#i-pause" : "#i-play");
    this.bar.classList.toggle("playing", playing);
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  }
}

export function fmt(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? h + ":" : ""}${mm}:${String(sec).padStart(2, "0")}`;
}
