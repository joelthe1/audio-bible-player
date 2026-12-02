/** Interface strings embedded in each page as <script id="i18n">. */
let strings: Record<string, string> | null = null;

export function t(key: string, vars: Record<string, string | number> = {}): string {
  if (!strings) {
    try {
      strings = JSON.parse(document.getElementById("i18n")?.textContent ?? "{}");
    } catch {
      strings = {};
    }
  }
  return (strings![key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
}

export function formatBytes(bytes: number): string {
  const lang = document.documentElement.lang || undefined;
  const gb = bytes >= 1e9;
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit: gb ? "gigabyte" : "megabyte",
    maximumFractionDigits: gb ? 1 : bytes < 1e7 ? 1 : 0,
  }).format(bytes / (gb ? 1e9 : 1e6));
}

export type AudioFormat = "webm" | "m4a";
const STORE_FORMAT = "ab:format";

/** The single audio format used on this device for both streaming and downloads. */
export function audioFormat(): AudioFormat {
  const saved = localStorage.getItem(STORE_FORMAT);
  if (saved === "webm" || saved === "m4a") return saved;
  return new Audio().canPlayType('audio/webm; codecs="opus"') === "probably" ? "webm" : "m4a";
}

export function setAudioFormat(f: AudioFormat): void {
  localStorage.setItem(STORE_FORMAT, f);
}

export function buildId(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="ab-build"]')?.content ?? "";
}

export function abs(path: string): string {
  return new URL(path, location.origin).href;
}
