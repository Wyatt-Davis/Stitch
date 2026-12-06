// Vite asset-URL imports (used by src/vite.ts only).
declare module '*?url' {
  const url: string;
  export default url;
}
// @ffmpeg/core ships no types; we only use it through the FfmpegCore interface.
declare module '@ffmpeg/core' {
  const createFFmpegCore: (opts?: object) => Promise<unknown>;
  export default createFFmpegCore;
}
