# Stitch: nicer licenses page

Replace the plain-text view with a simple styled page. Nothing fancy.

- New static page `licenses.html` (same Vite build, multi-page input or a small route; it must work as a static file). The menu's "Open-source licenses" link now points to it (still opens in a new tab). Keep `licenses.txt` published unchanged and link to it at the bottom as "Plain text version".
- Look: solid dark teal page #0B2422 (no shelf image), cream text #F3E6CC, Inter 15px/1.6, content column max-width 760px centered, 48px top padding.
- Header: small "Stitch" wordmark in the title font and mustard (about 40px) linking back to the app, then "Open-source licenses" as the page heading, then one line: "Stitch runs entirely in your browser using these open-source projects."
- Component list built from the sections in licenses.txt: one card per component (dark teal #0F2D2A, 12px radius, 1px brass border at 25%), showing name, version, license name as a small mustard pill, and the project link. Under each, a `<details>` "Show license text" that expands the full text in a monospace 12px box (max-height 360px, scrolls). Keep the GPL source-offer / corresponding-source notes from licenses.txt visible (not hidden in a details).
- Accessible: real headings, visible focus rings, AA contrast, works without JS.
- Add a test that licenses.html lists every component in licenses.txt.

Run tests, then publish to the same stitch-m4b.grok.me site.
