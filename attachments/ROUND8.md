# Stitch round 8: copy, menu, cleanup

Keep the current title font, layout, colors and dark espresso background. Keep all behavior and tests passing (update tests only where the copy below changes).

## 1. Copy: concise and obvious
- Subtitle under the title: "Convert MP3 chapters to an M4B audiobook."
- Drop zone headline: "Drop MP3s, folders, and cover art". Secondary line stays "or choose files · choose a folder".
- Footer line: "Files never leave your device." (only that; licenses move to the menu).
- Tighten every other visible string the same way: short, plain, no jargon, one idea per line. Examples: buttons like "Make audiobook" / "Download" / "Download again" / "Start over"; hints like "Drag to reorder". Error messages: say what went wrong and what to do in one short sentence. Don't change error codes.

## 2. Hamburger menu
- Small round menu button (three lines icon) in the top-right corner of the page, brass on transparent, mustard on hover, keyboard accessible (aria-expanded, Esc closes, click-outside closes, focus returns to the button).
- Opens a small walnut-styled dropdown with: "Open-source licenses" (opens licenses.txt in a new tab) and the theme toggle (see 4).
- Remove the licenses link from the footer.

## 3. Remove
- The two peg legs under the card.
- The brass rule with dots under the title.

## 4. Theme toggle must work
- The toggle currently does nothing. Make it a real 3-way setting in the menu: System / Light / Dark, saved in localStorage, default System, applied via a data-theme attribute on <html> with no flash on load (inline script in index.html).
- Dark = the current look. Light = same layout and walnut card, but a warm cream page (#F4EBDD) with faint wood grain, card inner panel #FBF6EE, cocoa text #2B1B12, same accents; keep WCAG AA.
- Add a test that toggling changes data-theme.

When done, run tests and publish to the same stitch-m4b.grok.me site.
