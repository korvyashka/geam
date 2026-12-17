import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "/tmp/results",
  timeout: 120_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.BASE_URL,
    // the gifs are made at this size: wide enough for a side-by-side diff, small enough for a README
    viewport: { width: 1360, height: 760 },
  },
});
