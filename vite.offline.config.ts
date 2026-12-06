import { defineConfig } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// One JS file and one CSS file, with fonts inlined. The worker and ffmpeg
// core are embedded later by scripts/build-stitch.mjs, so the Vite worker
// entry must stay out of this graph.
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist-offline",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    modulePreload: false,
    rollupOptions: {
      external: (id) => id === "@bindery/engine/vite" || id.endsWith("/packages/engine/src/vite.ts"),
      output: {
        inlineDynamicImports: true,
        entryFileNames: "app.js",
        assetFileNames: "app.[ext]",
      },
    },
  },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@ffmpeg/core", "@bindery/engine"] },
  plugins: [tailwindcss(), viteReact()],
});
