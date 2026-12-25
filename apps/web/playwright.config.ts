import { defineConfig, devices } from "@playwright/test";

/** Runs against a Palouse that's already up and has never been used. See .github/workflows/ci.yml. */
export default defineConfig({
  testDir: "./e2e",
  workers: 4,
  timeout: 30_000,
  reporter: "list",
  use: { baseURL: process.env.PALOUSE_BASE_URL ?? "http://localhost:3100", trace: "retain-on-failure" },
  projects: [
    { name: "setup", testMatch: "first-run.ts" },
    {
      name: "desktop",
      testMatch: "*.spec.ts",
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], storageState: "test-results/admin.json" },
    },
    {
      name: "phone",
      testMatch: "*.spec.ts",
      dependencies: ["setup"],
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 360, height: 740 },
        colorScheme: "dark",
        storageState: "test-results/admin-phone.json",
      },
    },
  ],
});
