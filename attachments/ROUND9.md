# Stitch round 9: "Library at golden hour" theme

Apply the look in MOCKUP-library.png / MOCKUP-library.html (reference only, rebuild it properly in the app's own CSS/SVG, don't paste the file). Visual only: keep all behavior, the current copy, the hamburger menu, the title font/size/shadow, layout and tests.

## Dark theme (default for Dark and for System when the OS is dark) = Library at golden hour
- Full-bleed background: deep teal-green library shelves (CSS/SVG, inline, no image downloads) with rows of book spines in teal/green/brass tones, brass shelf edges, a few plants.
- A hanging lamp at top-left casting a warm amber radial glow over the top-left of the page; rest of the scene stays dim so the card pops.
- Background is decorative: aria-hidden, pointer-events none, position fixed so it doesn't move when the page scrolls, and it scales cleanly from 390px to 2560px wide (books tile/repeat, no stretching).
- Card: dark teal panel with a brass frame and soft shadow, like the mockup. Drop zone dashed brass. File rows dark teal with the colored spine edge. Primary button mustard with dark text.
- Respect prefers-reduced-motion (if you add any lamp flicker/sway, make it very subtle and off under reduced motion).

## Light theme = same library, daytime
- Same shelf scene but daylight: pale sage/cream shelves, softer spine colors, no lamp glow (or a faint window light from top-right). Card cream with a brass/walnut frame, cocoa text, light drop zone and rows (no dark surfaces inside the card).

## Keep
- Title, menu, copy, footer, WCAG AA contrast, 13px/18px grey text, visible focus rings, page scrolling.

Run tests, then publish to the same stitch-m4b.grok.me site.
