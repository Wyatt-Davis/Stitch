# FIX-18: Licenses dialog — overflow + collapse

1. **Overflow:** in the Licenses dialog, text in the "FFmpeg WebAssembly core" and "mpg123 MP3 decoder" boxes runs outside the box (long URLs, file names, license IDs). Fix with `overflow-wrap: anywhere; word-break: break-word; min-width: 0;` on the box and its children, and wrap any `<pre>` (`white-space: pre-wrap`). Nothing may overflow at 320px–1440px widths.
2. **Collapse:** show each component as one compact row only: **Name · version · License (e.g. LGPL-2.1)** plus a source link. Everything else (full license text, notices, build details, written offer) goes inside a native `<details>`/`<summary>` ("Details ▸") that is closed by default. Keep the same layout in the offline `stitch.html`.
3. Keep an intro line of 1 sentence at most. All legally required notices must stay present inside the details, so nothing is removed.

**Tests:** every component starts collapsed; opening one shows its full text; no element's scrollWidth exceeds its box at 320px and 1280px.

Add tests. Change nothing else.
