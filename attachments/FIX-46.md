# FIX-46: Phone screen "Copy link" says "Copied" when nothing was copied

Reproduced on the live site (bundle `main-BC7oOlnx.js`, FIX-44) on 2026-11-24 with an iPhone user agent and clipboard permission denied. Fix it, add the test, and change nothing else.

## 1. No real fallback when the clipboard is blocked (P3)
- **Repro:** open the site with a phone user agent (block screen "Stitch works on a computer") in a browser where `navigator.clipboard.writeText` rejects (permission denied, insecure context, some in-app browsers). Tap "Copy link".
- **Actual:** the button turns to "Copied" for 2 s, but the clipboard is empty. No URL is shown anywhere to copy by hand. Screenshot: `qa/bh3/g-denied.png`.
- **Cause:** `b()` in `main-BC7oOlnx.js` (prettified ~line 14344) catches the `writeText` error, then runs the hidden off-screen `textarea` + `document.execCommand('copy')` fallback but ignores its `false` return. It always resolves, so `ee()` always shows "Copied".
- **Fix:**
  - `b()` returns `true` only if `writeText` resolved or `execCommand('copy')` returned `true`. Otherwise return `false`.
  - On `true`: show "Copied" for 2 s (unchanged).
  - On `false`: keep the label "Copy link" and show the address `https://stitch-m4b.grok.me` under the button as selectable text (`user-select: all`, readable size, wraps on 320 px). Select it if the browser allows. Never show "Copied" in this case.
  - Optionally show the address under the button all the time. Either way, the copied value stays the bare origin with no query or hash.
- **Test (browser, phone UA):** stub `navigator.clipboard.writeText` to reject and `document.execCommand` to return `false`. Tap Copy link: the label never reads "Copied", and the visible text `https://stitch-m4b.grok.me` is present. With a working clipboard the existing "Copied, reverts after 2 s" test still passes.

## Acceptance
The test above passes, and all existing tests pass.
