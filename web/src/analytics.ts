/**
 * Cloudflare Web Analytics (cookie-less). Configured via site.json at build time and only
 * loaded on the production host, so local runs and tests never report.
 * In-page navigation (pushState) is tracked by the beacon's SPA mode.
 */
export function loadAnalytics(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="ab-analytics"]');
  if (!meta) return;
  let cfg: { token?: string; host?: string };
  try {
    cfg = JSON.parse(meta.content);
  } catch {
    return;
  }
  if (!cfg.token || location.hostname !== cfg.host) return;
  const s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.dataset.cfBeacon = JSON.stringify({ token: cfg.token, spa: true });
  document.head.append(s);
}
