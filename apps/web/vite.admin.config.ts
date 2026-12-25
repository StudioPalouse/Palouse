import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The admin portal. A build of its own, so customers never download it. */
export default defineConfig({
  root: fileURLToPath(new URL("./admin", import.meta.url)),
  publicDir: "../public",
  plugins: [react(), tailwindcss()],
  // Keep every asset a file: the content security policy doesn't allow data: fonts.
  build: { assetsInlineLimit: 0, outDir: "../dist-admin", emptyOutDir: true },
  server: { port: 3103, strictPort: true, proxy: { "/api": { target: "http://localhost:3102", changeOrigin: false } } },
});
