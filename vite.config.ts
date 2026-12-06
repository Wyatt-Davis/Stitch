import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Static SPA. `0.0.0.0:8080` is the live-preview contract.
export default defineConfig({
  base: "./",
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        licenses: "licenses.html",
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
  },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@ffmpeg/core", "@bindery/engine"] },
  plugins: [tailwindcss(), viteReact()],
});
