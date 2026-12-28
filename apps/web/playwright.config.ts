import { defineConfig, devices } from "@playwright/test";

/** Each run has an address of its own, so the limits on signing in count them apart. See scripts/e2e.yml. */
const from = (address: string) => ({ extraHTTPHeaders: { "x-test-address": address } });

/** `PHONE=webkit` runs the phone tests in the engine behind Safari, which is the only one an iPhone has. */
const webkit = process.env.PHONE === "webkit";

/** Runs against a Palouse that's already up and has never been used. See .github/workflows/ci.yml. */
export default defineConfig({
  testDir: "./e2e",
  workers: 4,
  // Safari's engine is about three times slower on GitHub's machines.
  timeout: webkit ? 90_000 : 30_000,
  reporter: "list",
  use: {
    baseURL: process.env.PALOUSE_BASE_URL ?? "http://localhost:3100",
    trace: "retain-on-failure",
    browserName: webkit ? "webkit" : "chromium",
  },
  projects: [
    { name: "setup", testMatch: "first-run.ts", use: from("192.0.2.1") },
    {
      name: "desktop",
      testMatch: "*.spec.ts",
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], ...from("192.0.2.2"), storageState: "test-results/admin.json" },
    },
    {
      name: "phone",
      testMatch: "*.spec.ts",
      dependencies: ["setup"],
      use: {
        ...devices[webkit ? "iPhone 15" : "Pixel 7"],
        ...from("192.0.2.3"),
        viewport: { width: 360, height: 740 },
        colorScheme: "dark",
        storageState: "test-results/admin-phone.json",
      },
    },
  ],
});
