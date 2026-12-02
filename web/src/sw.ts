/**
 * Service worker.
 *
 * - App shell (assets, icons, home/storage/offline pages, Bible indexes, manifests) is
 *   precached per build.
 * - Pages: network first; falls back to downloaded chapter pages, the shell, then /offline/.
 * - Audio: served from the download cache (with Range support) when present; otherwise
 *   streamed from the network and NOT cached — saving only happens on explicit download.
 */
import { AUDIO_CACHE, H_OFFLINE, PAGES_CACHE, SHELL_PREFIX, isAudioPath } from "./shared";

declare const self: ServiceWorkerGlobalScope;
declare const __BUILD__: string;
declare const __SHELL__: string[];

const SHELL_CACHE = SHELL_PREFIX + __BUILD__;
const KEEP = new Set([SHELL_CACHE, AUDIO_CACHE, PAGES_CACHE]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(__SHELL__.map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("ab-") && !KEEP.has(name)) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isAudioPath(url.pathname)) {
    event.respondWith(audio(req));
  } else if (req.mode === "navigate" || url.pathname.endsWith("/")) {
    event.respondWith(page(req, url));
  } else if (url.pathname.endsWith("/manifest.json")) {
    event.respondWith(networkFirst(req));
  } else if (url.pathname.startsWith("/assets/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(cacheFirst(req));
  }
});

async function shellMatch(req: Request | string, ignoreSearch = false): Promise<Response | undefined> {
  const cache = await caches.open(SHELL_CACHE);
  return cache.match(req, { ignoreSearch });
}

async function cacheFirst(req: Request): Promise<Response> {
  // Exact match first; older downloaded pages may reference previous asset versions.
  return (await shellMatch(req)) ?? fetch(req).catch(async () => {
    const fallback = await shellMatch(req, true);
    if (fallback) return fallback;
    throw new Error("offline");
  });
}

async function networkFirst(req: Request): Promise<Response> {
  try {
    return await fetch(req);
  } catch {
    const hit = await shellMatch(req, true);
    if (hit) return hit;
    throw new Error("offline");
  }
}

async function page(req: Request, url: URL): Promise<Response> {
  try {
    const res = await fetch(req);
    if (res.ok || res.status === 404) return res;
    throw new Error(String(res.status));
  } catch {
    const key = url.origin + url.pathname;
    const downloaded = await (await caches.open(PAGES_CACHE)).match(key);
    if (downloaded) return downloaded;
    const shell = await shellMatch(key);
    if (shell) return shell;
    const offline = await shellMatch("/offline/");
    if (offline) {
      const headers = new Headers(offline.headers);
      headers.set(H_OFFLINE, "1");
      return new Response(offline.body, { status: 200, headers });
    }
    return new Response("Offline", { status: 503, headers: { [H_OFFLINE]: "1" } });
  }
}

async function audio(req: Request): Promise<Response> {
  const hit = await (await caches.open(AUDIO_CACHE)).match(req.url);
  return hit ? ranged(req, hit) : fetch(req);
}

/** Serve (part of) a cached response, honouring the Range header. */
async function ranged(req: Request, res: Response): Promise<Response> {
  const range = req.headers.get("range");
  const type = res.headers.get("content-type") ?? "application/octet-stream";
  const blob = await res.blob();
  const size = blob.size;
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!m || (!m[1] && !m[2])) {
    return new Response(blob, {
      status: 200,
      headers: { "Content-Type": type, "Content-Length": String(size), "Accept-Ranges": "bytes" },
    });
  }
  let start: number, end: number;
  if (m[1]) {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  } else {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1, type), {
    status: 206,
    headers: {
      "Content-Type": type,
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
    },
  });
}
