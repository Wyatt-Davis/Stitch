import { defineConfig, type Plugin } from "vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const pagesBase = "/Stitch/";

/**
 * Vite leaves root-absolute URLs alone, so `url("/library-bg.webp")` would miss
 * the Pages prefix. Prefix those in the production CSS. The dev server stays at
 * `/`, and the single-file build uses vite.offline.config.ts.
 */
function pagesPublicUrls(): Plugin {
  return {
    name: "pages-public-urls",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== "asset" || typeof item.source !== "string" || !item.fileName.endsWith(".css")) continue;
        item.source = item.source.replace(/url\((['"]?)\/(?!\/|Stitch\/)/g, `url($1${pagesBase}`);
      }
    },
  };
}

// Static SPA. `0.0.0.0:8080` is the live-preview contract.
// The production build is served at https://wyatt-davis.github.io/Stitch/.
export default defineConfig(({ command }) => ({
  base: command === "build" ? pagesBase : "./",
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
  plugins: [tailwindcss(), viteReact(), pagesPublicUrls()],
}));
