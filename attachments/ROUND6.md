# Bindery round 6: instructions for Grok Build

Apply to the round-5 code. This round adds an open-source licenses page. Nothing else changes.
Rules: do NOT change `packages/engine`. Keep it a static SPA. Keep all round-5 behavior. Keep the 19 tests, typecheck and build green. In your reply, report per item what changed.

1. **Add the file.** Copy the attached `licenses.txt` to `public/licenses.txt` unchanged (about 72 KB, plain UTF-8). Vite copies it to `dist/licenses.txt`; confirm it is there after `npm run build` and that the preview serves it at `/licenses.txt` as `text/plain`.
2. **Add the link** at `src/bindery/app.tsx:1042`, the footer `<p className="foot">`. Result on one line:
   `Files never leave your device. · Open-source licenses`
   - Markup: `Files never leave your device.<span className="sep" aria-hidden="true"> · </span><a className="foot-link" href="licenses.txt" target="_blank" rel="noopener noreferrer">Open-source licenses</a>`. Use a relative `href` (no leading slash) so it works from any base path.
   - Style (`.foot`, styles.css:148 and :629): same 13px muted style as the sentence (`color: var(--muted)`, `font-size: 13px`, `line-height: 18px`). The separator is muted with 6px margin on each side (`margin: 0 6px`, spaces get trimmed in flex). The link inherits the color and size, no underline at rest, `text-decoration: underline` on `:hover` and `:focus-visible`. Keep a visible focus ring.
   - It must not wrap or shift anything at 390px wide; if it doesn't fit on one line there, let the whole footer wrap centered rather than overflow.
3. **No other changes.** Don't edit anything else, add dependencies, or touch `packages/engine`. After the build, check `dist/` has `licenses.txt` and that the 19 tests, typecheck and build pass.
