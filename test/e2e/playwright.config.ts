import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "/results/artifacts",
  timeout: 60_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.BASE_URL,
    viewport: { width: 1500, height: 900 },
    screenshot: "only-on-failure",
  },
});
