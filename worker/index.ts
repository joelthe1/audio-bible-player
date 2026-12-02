/**
 * Cloudflare Worker: serves audio from R2 (with Range + conditional requests) and
 * everything else from static assets (dist/).
 *
 * Static assets alone can't answer Range requests with 206, which Safari needs to stream
 * and every browser needs to seek efficiently.
 */

interface Env {
  ASSETS: Fetcher;
  AUDIO: R2Bucket;
}

const AUDIO_PATH = /^\/[a-z0-9_-]+\/audio\/[a-z0-9]+\/\d+\.(webm|m4a)$/;
const TYPES: Record<string, string> = { webm: "audio/webm", m4a: "audio/mp4" };
const IMMUTABLE = "public, max-age=31536000, immutable";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = AUDIO_PATH.exec(url.pathname);
    if (!match) return env.ASSETS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    return serveAudio(request, env, url.pathname.slice(1), TYPES[match[1]]);
  },
} satisfies ExportedHandler<Env>;

async function serveAudio(request: Request, env: Env, key: string, type: string): Promise<Response> {
  const head = await env.AUDIO.head(key);
  if (!head) return notFound(env, request);

  const headers = new Headers({
    "Content-Type": type,
    "Cache-Control": IMMUTABLE,
    "Accept-Ranges": "bytes",
    ETag: head.httpEtag,
    "Last-Modified": head.uploaded.toUTCString(),
    "X-Content-Type-Options": "nosniff",
  });

  // Conditional GET (If-None-Match / If-Modified-Since).
  const inm = request.headers.get("If-None-Match");
  if (inm && inm.split(",").some((t) => t.trim() === head.httpEtag || t.trim() === "*")) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRange(request.headers.get("Range"), head.size, request.headers.get("If-Range"), head.httpEtag);
  if (range === "invalid") {
    headers.set("Content-Range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  const status = range ? 206 : 200;
  const length = range ? range.length : head.size;
  headers.set("Content-Length", String(length));
  if (range) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
  if (request.method === "HEAD") return new Response(null, { status, headers });

  const obj = await env.AUDIO.get(key, range ? { range } : undefined);
  if (!obj) return notFound(env, request);
  return new Response(obj.body, { status, headers });
}

/** Single byte range per RFC 9110; multi-range requests fall back to the full body. */
function parseRange(
  header: string | null, size: number, ifRange: string | null, etag: string,
): { offset: number; length: number } | null | "invalid" {
  if (!header) return null;
  if (ifRange && ifRange !== etag) return null; // representation changed: send it all
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number, end: number;
  if (m[1]) {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  } else {
    const suffix = Number(m[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  }
  if (start >= size || start > end) return "invalid";
  return { offset: start, length: end - start + 1 };
}

/** Audio isn't in static assets, so this yields the site's 404 page. */
function notFound(env: Env, request: Request): Promise<Response> {
  return env.ASSETS.fetch(request);
}
