# FIX-28: Chapter source line redesign

Replace the lookup rows under the chapter list with ONE line:

- **Found:** `[check icon] Chapter names found on Audible (use a different link)`
  - Check icon: inline SVG (not emoji), 14px, accent/green, vertically centered, left of the text.
  - "Audible" is a link to the exact listing used (`https://www.audible.com/pd/{ASIN}`, regional domain if applicable), new tab.
  - "(use a different link)" includes the parentheses, is the clickable control that opens the existing paste-link input, and is smaller (≈11–12px) and dimmer (lower-contrast muted color) than the main text.
- **Not found** (after title+author are known and lookup finished with no match, or a pasted link failed): `[x icon] Failed to find chapter names on Audible. Add a link to source chapter names.`
  - X icon: inline SVG, 14px, muted red/warm, left of the text.
  - "Add a link" is the link that opens the paste-link input.
- Looking up: keep "Looking up chapter names…".
- **Remove "Convert to Numbered Chapters" entirely** (and its row). Numbered names remain the automatic fallback.

Add tests. Change nothing else.
