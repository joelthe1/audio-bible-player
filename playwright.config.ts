import { defineConfig, devices } from "@playwright/test";

const PORT = 8766;

export default defineConfig({
  testDir: "tests",
  timeout: 60_000,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 420, height: 860 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 420, height: 860 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 420, height: 860 } } },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        viewport: { width: 420, height: 860 },
        launchOptions: {
          firefoxUserPrefs: {
            "media.autoplay.default": 0,
            "dom.storageManager.prompt.testing": true,
            "dom.storageManager.prompt.testing.allow": true,
          },
        },
      },
    },
  ],
  webServer: {
    command: `uv run python tests/make_fixtures.py && uv run serve --dir tests/.work/dist --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    stdout: "ignore",
    timeout: 120_000,
  },
});
