import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/**/*.test.ts", "packages/*/test/**/*.test.ts", "scanner/test/**/*.test.ts"],
    globalSetup: "./apps/server/test/global-setup.ts",
    testTimeout: 20_000,
  },
});
