import { defineConfig, devices } from "@playwright/test";

// These specs supply their own CIP-30, chain and API fixtures. Keep the
// allowlist paired with the setup override so no spending spec can opt out.
const localProfiles = process.env.PLAYWRIGHT_LOCAL_PROFILES === "1";

export default defineConfig({
  testDir: "./tests",
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? "test-results",
  ...(localProfiles
    ? { testMatch: /\/(contacts|user-profile|recipients)\.spec\.ts$/ }
    : { globalSetup: "./global-setup.ts" }),
  timeout: 120_000,
  // Playwright's 5s default is too tight when 3 workers hit the app cold —
  // assertions that gate on tRPC round-trips false-fail under contention.
  expect: { timeout: 15_000 },
  retries: 0,
  // The ring-transfer legs spend from distinct wallets and run in parallel —
  // one worker per leg. Default worker detection inside a container can
  // resolve to 1, which would silently serialize them again.
  workers: Number(process.env.PLAYWRIGHT_WORKERS ?? "3"),
  reporter: [
    [
      "html",
      {
        open: "never",
        outputFolder: process.env.PLAYWRIGHT_HTML_REPORT ?? "playwright-report",
      },
    ],
    ["line"],
  ],
  use: {
    baseURL: process.env.APP_URL ?? "http://localhost:3000",
    headless: true,
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    },
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
