import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keep every asset a file: the content security policy doesn't allow data: fonts.
  build: { assetsInlineLimit: 0 },
  server: { port: 3101, proxy: { "/api": { target: "http://localhost:3100", changeOrigin: false } } },
});
