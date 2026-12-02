/** Constants shared between the page and the service worker. */
export const AUDIO_CACHE = "ab-audio-v1";   // downloaded audio (kept across builds)
export const PAGES_CACHE = "ab-pages-v1";   // pages of downloaded chapters (kept across builds)
export const SHELL_PREFIX = "ab-shell-";    // app shell, one cache per build

/** Custom headers stored with downloaded pages. */
export const H_AUDIO = "x-ab-audio";        // URL of the audio stored with this page
export const H_SIZE = "x-ab-size";          // audio bytes
export const H_BUILD = "x-ab-build";        // build id the page came from
export const H_OFFLINE = "x-ab-offline";    // marks the offline fallback page

export function isAudioPath(pathname: string): boolean {
  return /\/audio\/.+\.(webm|m4a)$/.test(pathname);
}
