import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  workers: 1,
  timeout: 90_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.PUBLIC_ORIGIN ?? "https://sentineldesk.localhost:9443",
    channel: process.env.BROWSER_CHANNEL ?? (process.platform === "win32" ? "chrome" : undefined),
    screenshot: "off",
    trace: "off",
  },
});
