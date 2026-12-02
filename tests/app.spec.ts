import { spawn } from "node:child_process";
import { once } from "node:events";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

interface Server { url: string; stop: () => Promise<void> }

/**
 * Each test gets its own server so "offline" can mean really offline: Playwright's
 * setOffline() doesn't cover service-worker requests in every engine, so goOffline()
 * also stops the server.
 */
const test = base.extend<{ server: Server }>({
  server: async ({}, use, testInfo) => {
    const port = 8800 + testInfo.parallelIndex;
    const proc = spawn(".venv/bin/serve", ["--dir", "tests/.work/dist", "--port", String(port)], { stdio: "ignore" });
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try { if ((await fetch(url)).ok) break; } catch { /* not up yet */ }
      if (i > 100) throw new Error("server did not start");
      await new Promise((r) => setTimeout(r, 50));
    }
    const stop = async () => {
      if (proc.exitCode !== null || proc.signalCode) return;
      proc.kill();
      await once(proc, "exit");
    };
    await use({ url, stop });
    await stop();
  },
  baseURL: async ({ server }, use) => use(server.url),
});

async function goOffline(context: BrowserContext, server: Server): Promise<void> {
  await server.stop();
  await context.setOffline(true);
}

// Fixture data (tests/make_fixtures.py):
//   Alpha (verse timings): 2JN 1, 3JN 1, JUD 1 — ~7 s, 7 s, 4 s
//   Beta  (chapter only):  2JN 1, 3JN 1, JUD 1 — 4 s each

const player = (page: Page) => page.locator("#player");
const bigPlay = (page: Page) => page.locator(".big-play");
const dlChapter = (page: Page) => page.locator('button[data-dl="chapter"]');

/** Wait until the service worker controls the page (reloading once if needed). */
async function withServiceWorker(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) {
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  }
}

async function audioTime(page: Page): Promise<number> {
  const text = await page.locator("[data-role=current]").textContent();
  const [m, s] = (text ?? "0:00").split(":").map(Number);
  return m * 60 + s;
}

/** Seek via the player's range input. */
async function seek(page: Page, seconds: number): Promise<void> {
  await page.locator("[data-role=seek]").evaluate((el: HTMLInputElement, t) => {
    el.value = String(t);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, seconds);
}

test.beforeEach(async ({ page }) => {
  page.on("dialog", (d) => d.accept());
});

test("browse, play, verse navigation and auto-advance", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Alpha" }).click();
  await page.locator("[id=\"2jn\"] summary").click();
  await page.locator('[id="2jn"] a[href="/alpha/2jn/1/"]').click();
  await expect(page).toHaveURL(/\/alpha\/2jn\/1\/$/);

  await bigPlay(page).click();
  await expect(player(page)).toHaveClass(/playing/);
  await expect(page.locator(".player-title")).toHaveText("2 John 1:1");

  await page.locator('a[data-verse="3"]').click();
  await expect(page.locator(".player-title")).toHaveText("2 John 1:3");
  await expect(page.locator('a[data-verse="3"]')).toHaveAttribute("aria-current", "true");

  // End of chapter → next chapter, view follows.
  await expect(page).toHaveURL(/\/alpha\/3jn\/1\/$/, { timeout: 15_000 });
  await expect(page.locator(".player-title")).toHaveText(/^3 John 1/);
  await expect(player(page)).toHaveClass(/playing/);
});

test("app shell works offline; undownloaded chapters show the offline page", async ({ page, context, server }) => {
  await page.goto("/");
  await withServiceWorker(page);
  await goOffline(context, server);

  await page.goto("/alpha/");
  await expect(page.locator("h1")).toHaveText("Alpha");
  await expect(page.locator("body")).toHaveClass(/is-offline/);
  await expect(page.locator('a[href="/alpha/2jn/1/"]')).toHaveClass(/unavailable/);

  await page.goto("/alpha/2jn/1/");
  await expect(page.locator("h1")).toHaveText("You're offline");
});

test("download a chapter, then play and seek offline", async ({ page, context, server }) => {
  await page.goto("/alpha/2jn/1/");
  await withServiceWorker(page);

  await dlChapter(page).click();
  await expect(dlChapter(page)).toHaveAttribute("data-state", "done");

  await goOffline(context, server);
  await page.reload();
  await expect(page.locator(".offline-note")).toBeHidden();
  await bigPlay(page).click();
  await expect(player(page)).toHaveClass(/playing/);
  await expect.poll(() => audioTime(page)).toBeGreaterThanOrEqual(1);

  // Seeking requires Range responses from the service worker.
  await seek(page, 5);
  await expect.poll(() => audioTime(page)).toBeGreaterThanOrEqual(5);
  await expect(page.locator(".player-title")).toHaveText("2 John 1:3");
});

test("download whole Bible; offline auto-advance between downloaded chapters", async ({ page, context, server }) => {
  await page.goto("/beta/");
  await withServiceWorker(page);

  const all = page.locator('button[data-dl="bible"]');
  await expect(all).toBeVisible();
  await all.click(); // confirm dialog auto-accepted
  await expect(all).toHaveAttribute("data-state", "done", { timeout: 20_000 });
  await expect(page.locator('[data-mark="2JN"]')).toHaveAttribute("data-state", "done");
  await page.locator("[id=\"2jn\"] summary").click();
  await expect(page.locator('a[href="/beta/2jn/1/"]')).toHaveClass(/saved/);

  await goOffline(context, server);
  await page.goto("/beta/2jn/1/");
  await expect(page.locator("h1")).toContainText("2 यूहन्ना");
  await bigPlay(page).click();
  await expect(page).toHaveURL(/\/beta\/3jn\/1\/$/, { timeout: 15_000 });
  await expect(player(page)).toHaveClass(/playing/);
  await expect.poll(() => audioTime(page)).toBeGreaterThanOrEqual(1);
});

test("book download and removal; storage page", async ({ page }) => {
  await page.goto("/alpha/");
  await withServiceWorker(page);
  await page.locator("[id=\"jud\"] summary").click();
  const book = page.locator('button[data-dl="book"][data-book="JUD"]');
  await book.click();
  await expect(book).toHaveAttribute("data-state", "done");

  await page.goto("/storage/");
  await expect(page.locator(".storage-books li")).toHaveCount(1);
  await expect(page.locator(".storage-books li")).toContainText("Jude");
  await expect(page.locator(".storage-books li .meta")).toContainText("1/1");

  await page.locator(".remove-all").click();
  await expect(page.locator(".empty")).toBeVisible();
  const counts = await page.evaluate(async () => [
    (await (await caches.open("ab-pages-v1")).keys()).length,
    (await (await caches.open("ab-audio-v1")).keys()).length,
  ]);
  expect(counts).toEqual([0, 0]);

  // Chapter-level removal.
  await page.goto("/alpha/jud/1/");
  await dlChapter(page).click();
  await expect(dlChapter(page)).toHaveAttribute("data-state", "done");
  await dlChapter(page).click(); // confirm auto-accepted
  await expect(dlChapter(page)).toHaveAttribute("data-state", "none");
});

test("stale downloads are refreshed in the background", async ({ page }) => {
  await page.goto("/alpha/jud/1/");
  await withServiceWorker(page);
  await dlChapter(page).click();
  await expect(dlChapter(page)).toHaveAttribute("data-state", "done");

  // Pretend the stored chapter came from an older encode and build.
  const current = await page.evaluate(async () => {
    const pages = await caches.open("ab-pages-v1");
    const audio = await caches.open("ab-audio-v1");
    const url = location.origin + "/alpha/jud/1/";
    const res = (await pages.match(url))!;
    const audioUrl = res.headers.get("x-ab-audio")!;
    const old = audioUrl.replace(/\?v=.*/, "?v=old");
    const headers = new Headers(res.headers);
    headers.set("x-ab-audio", old);
    headers.set("x-ab-build", "old");
    await pages.put(url, new Response(await res.text(), { headers }));
    await audio.put(location.origin + old, (await audio.match(location.origin + audioUrl))!);
    await audio.delete(location.origin + audioUrl);
    return audioUrl;
  });

  await page.reload();
  await expect.poll(() => page.evaluate(async () => {
    const res = await (await caches.open("ab-pages-v1")).match(location.origin + "/alpha/jud/1/");
    const keys = (await (await caches.open("ab-audio-v1")).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
    return { audio: res?.headers.get("x-ab-audio"), keys };
  }), { timeout: 15_000 }).toEqual({ audio: current, keys: [current] });
});

test("disabled Bibles are not published", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator(".bible-list a")).toHaveText(["Alpha", "Beta"]);
  expect((await request.get("/gamma/")).status()).toBe(404);
  expect((await request.get("/gamma/manifest.json")).status()).toBe(404);
});

test("analytics only load on the configured host", async ({ page, server }) => {
  const beacons: string[] = [];
  await page.route("https://static.cloudflareinsights.com/**", (route) => {
    beacons.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/javascript", body: "" });
  });

  const res = await page.goto("/");
  expect(await res!.headerValue("content-security-policy") ?? "").toBe("");  // dev server: no headers
  await page.waitForLoadState("networkidle");
  expect(beacons).toEqual([]);

  // Same site via the configured host name.
  await page.goto(server.url.replace("127.0.0.1", "localhost") + "/beta/");
  await expect.poll(() => beacons.length).toBe(1);
  const cfg = await page.locator("script[data-cf-beacon]").getAttribute("data-cf-beacon");
  expect(JSON.parse(cfg!)).toEqual({ token: "test-token", spa: true });
});

test("installable: web manifest, icons and service worker", async ({ page, request }) => {
  await page.goto("/");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await request.get(href!)).json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok()).toBe(true);
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable")).toBe(true);
  await withServiceWorker(page);
});
