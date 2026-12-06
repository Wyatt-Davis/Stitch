# Bindery – Round 5 (polish only; engine untouched)

Do NOT change anything in packages/engine. Keep all 19 tests passing, typecheck and build green.

1. **Reorder hint stays visible.** Remove every `setHintOn(false)` call (around app.tsx:797, :828, and the one reached via `onUsed()` from `commitEdit`) so "Drag to reorder. Click a name to rename it." never hides. Nothing below it may shift after a drag, drop-back, or rename.
2. **Grey text 12px → 13px.** In `styles.css`, change every `font-size: 12px` to `13px`, and each `line-height: 16px` paired with one to `18px`. Leave `.banner pre` at 12px.
3. **Progress shimmer for the whole run.** While making, keep the `indeterminate` shimmer on `.bar` (across the full track, behind the fill) for the entire run, not only before the first percent. 1.5s loop. The existing prefers-reduced-motion rule must still turn it off.
4. **Delete leftover scaffolding.** Delete `server/`, `scripts/grok-pwa-plugin.mjs` and any other `scripts/grok-pwa-*`, `install-page.html` (wherever it lives), and the unused scripts brand-check, migrate, sign-out-plan, check-auth-invariant, preview-thumbnail. Keep only files referenced by `package.json`, `vite.config.ts`, or `startup.sh`. If the preview truly needs a file, keep it and tell me which and why.

Report: tests/typecheck/build results and a list of deleted files.
