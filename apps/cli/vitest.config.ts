import { defineConfig } from "vitest/config";

/** Without the database that the other tests need, so these also run on Windows and macOS. */
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 } });
