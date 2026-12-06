import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist-offline");
const publicDir = path.join(root, "public");

const built = spawnSync(
  process.execPath,
  [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--config", "vite.offline.config.ts"],
  { cwd: root, stdio: "inherit" },
);
if (built.status !== 0) process.exit(built.status ?? 1);

const workerOut = path.join(outDir, "worker.js");
const encodePath = path.join(root, "packages/engine/src/encode-ffmpeg.ts");
const loadFfmpegCore = `export async function loadFfmpegCore(_coreURL: string, _wasmURL: string): Promise<FfmpegCore> {
  const g = globalThis as typeof globalThis & {
    __STITCH_CORE_URL?: string;
    __STITCH_WASM_URL?: string;
    __STITCH_WASM_BYTES?: Uint8Array;
    __STITCH_ASSET_ERROR?: string;
  };
  const coreURL = g.__STITCH_CORE_URL;
  const wasmURL = g.__STITCH_WASM_URL;
  const wasmBinary = g.__STITCH_WASM_BYTES;
  if (!coreURL || !wasmURL || !wasmBinary) {
    throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'Could not load the fallback AAC encoder', detail: g.__STITCH_ASSET_ERROR || 'offline ffmpeg blobs are not ready' });
  }
  try {
    const mod = (await import(/* @vite-ignore */ coreURL)) as { default: (opts: object) => Promise<FfmpegCore> };
    return await mod.default({
      wasmBinary,
      mainScriptUrlOrBlob: \`\${coreURL}#\${btoa(JSON.stringify({ wasmURL, workerURL: '' }))}\`,
    });
  } catch (e) {
    throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'Could not load the fallback AAC encoder', detail: String((e as Error)?.message ?? e) });
  }
}
`;

await esbuild.build({
  entryPoints: [path.join(root, "packages/engine/src/worker.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  outfile: workerOut,
  logLevel: "warning",
  legalComments: "none",
  banner: {
    js: `self.addEventListener("message", function stitchAssets(ev) {
  var data = ev.data;
  if (!data || data.type !== "stitch-assets") return;
  self.removeEventListener("message", stitchAssets);
  try {
    self.__STITCH_WASM_BYTES = data.wasm;
    self.__STITCH_CORE_URL = URL.createObjectURL(new Blob([data.core], { type: "text/javascript" }));
    self.__STITCH_WASM_URL = URL.createObjectURL(new Blob([data.wasm], { type: "application/wasm" }));
  } catch (err) {
    self.__STITCH_ASSET_ERROR = String(err && err.message || err);
  }
});`,
  },
  plugins: [
    {
      name: "offline-ffmpeg-blobs",
      setup(build) {
        build.onLoad({ filter: /[/\\]encode-ffmpeg\.ts$/ }, async (args) => {
          if (path.resolve(args.path) !== encodePath) return null;
          const src = await fs.promises.readFile(args.path, "utf8");
          const start = src.indexOf("export async function loadFfmpegCore");
          if (start < 0) throw new Error("loadFfmpegCore not found");
          return { contents: src.slice(0, start) + loadFfmpegCore, loader: "ts" };
        });
      },
    },
  ],
});

const appJs = fs.readFileSync(path.join(outDir, "app.js"), "utf8");
const appSource = appJs.replace(/<\/script/gi, "<\\/script");
const cssPath = path.join(outDir, "app.css");
let css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, "utf8") : "";

const mime = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};

function dataUrl(file) {
  const ext = path.extname(file).toLowerCase();
  const type = mime[ext] ?? "application/octet-stream";
  return `data:${type};base64,${fs.readFileSync(file).toString("base64")}`;
}

css = css.replace(/url\(([^)]+)\)/g, (full, raw) => {
  const spec = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!spec || spec.startsWith("data:") || spec.startsWith("#") || spec.startsWith("blob:")) return full;
  const rel = spec.replace(/^\.\//, "");
  const candidates = [
    path.join(publicDir, rel.replace(/^\//, "")),
    path.join(outDir, rel.replace(/^\//, "")),
    path.join(root, rel.replace(/^\//, "")),
  ];
  const file = candidates.find((item) => fs.existsSync(item) && fs.statSync(item).isFile());
  if (!file) throw new Error(`stitch.css still points at a file that would be fetched: ${spec}`);
  return `url("${dataUrl(file)}")`;
});

const leftover = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]).filter((u) => !u.includes("data:"));
if (leftover.length) throw new Error(`unresolved css urls: ${leftover.join(", ")}`);

const core = fs.readFileSync(path.join(root, "node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.js"));
const wasm = fs.readFileSync(path.join(root, "node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm"));
const worker = fs.readFileSync(workerOut, "utf8");

if (/^\s*import\s/m.test(worker) || /^\s*export\s/m.test(worker)) throw new Error("worker bundle still has static imports");
if (worker.includes("import.meta")) throw new Error("classic worker cannot use import.meta");
if (!worker.includes("__STITCH_CORE_URL") || !worker.includes("__STITCH_WASM_URL") || !worker.includes("wasmBinary")) {
  throw new Error("worker bundle is missing the offline ffmpeg blob loader");
}
if (!appJs.includes("stitch-assets")) throw new Error("app bundle does not post ffmpeg bytes to the worker");
if (/type:\s*["']module["']/.test(appJs)) throw new Error("offline app still starts a module worker");

function iconData(name) {
  const file = path.join(publicDir, name);
  if (!fs.existsSync(file)) throw new Error(`missing favicon asset: ${name}`);
  return dataUrl(file);
}
const iconSvg = iconData("favicon.svg");
const iconPng = iconData("favicon-32.png");
const iconIco = iconData("favicon.ico");
const iconApple = iconData("apple-touch-icon.png");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Stitch</title>
<link rel="icon" type="image/svg+xml" href="${iconSvg}" />
<link rel="icon" type="image/png" sizes="32x32" href="${iconPng}" />
<link rel="icon" type="image/x-icon" href="${iconIco}" sizes="32x32" />
<link rel="apple-touch-icon" sizes="180x180" href="${iconApple}" />
<style>
${css}
</style>
</head>
<body>
<div id="root"></div>
<script>
(function () {
  function bytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  var workerUrl = URL.createObjectURL(new Blob([bytes("${Buffer.from(worker).toString("base64")}")], { type: "text/javascript" }));
  window.__STITCH_OFFLINE__ = {
    workerUrl: workerUrl,
    coreBytes: bytes("${core.toString("base64")}"),
    wasmBytes: bytes("${wasm.toString("base64")}")
  };
})();
</script>
<script type="module">
${appSource}
</script>
</body>
</html>
`;

const target = path.join(publicDir, "stitch.html");
fs.writeFileSync(target, html);
const dist = path.join(root, "dist");
if (fs.existsSync(dist)) fs.copyFileSync(target, path.join(dist, "stitch.html"));
const mb = (fs.statSync(target).size / 1024 / 1024).toFixed(1);
console.log(`wrote ${target} (${mb} MB)`);
