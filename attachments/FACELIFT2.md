# Stitch facelift 2: dark mid-century modern bookcase

Change ONLY visual styling. Keep every behavior, all copy, error codes, the download/"Download again" flow, progress lines, ETA logic, reorder hint, list cap and fade, card vertical centering, normal page scrolling, and the footer licenses link exactly as they are. All tests must still pass. This replaces the cream/blob theme from FACELIFT.md.

## 1. Title
- Move "Stitch" out of the card: a big centered title above the card, centered horizontally.
- Font: Shrikhand (self-host via @fontsource/shrikhand), a groovy 70s display face. Size clamp(56px, 11vw, 112px), line-height 1, slight letter-spacing -0.01em.
- Color: mustard #E8A928 with a stacked retro offset shadow: 3px 3px 0 #C4511A, 6px 6px 0 #2F6F6A.
- Under it, a thin brass rule (120px wide, 2px, #B8925A) with small dots at each end.
- Under 560px tall or 420px wide, scale down so title + card still fit.

## 2. Overall dark theme (single theme, drop the light/dark split)
- Page background: deep espresso #15100C with a subtle vertical wood-grain texture (repeating-linear-gradient of faint warm lines, ~4% opacity) and a soft radial warm glow behind the card, like lamp light (#E8A928 at 8%).
- Remove the animated blobs and the grain overlay.
- Palette: walnut #5B3A22, teak #8A5A33, brass #B8925A, mustard #E8A928, burnt orange #C4511A, avocado #7D8A3A, teal #2F6F6A, cream text #F3E6CF, muted text #BFAE94.

## 3. Card as a mid-century bookcase cabinet
- Card body: a walnut cabinet. Outer frame 10px thick in a teak-to-walnut wood gradient with fine grain lines, 14px outer radius, inner panel dark #1E1610 with an inset shadow so it reads as the inside of a shelf.
- Two short tapered peg legs under the card (pure CSS pseudo-elements, brass-capped, angled outward), decorative only.
- Thin brass horizontal "shelf" dividers (1px #B8925A at 40%) separate the drop zone, the file list, and the actions/progress area.

## 4. Drop zone = empty shelf
- Dark inset well with a dashed brass border (2px, rounded dashes). Drag-over: border turns solid mustard, background gets a warm mustard glow, scale 1.01.

## 5. File rows = book spines
- Each row is a horizontal "book spine": 12px radius on the right side, 4px on the left, a 6px colored left edge cycling through mustard, burnt orange, avocado, teal, teak (by index). Row background #241A13, cream text.
- Track number in a small brass circle badge. Drag handle turns mustard on hover.
- Rejected rows: deep red tint #3A1612 with the existing error text in #F09A80.

## 6. Buttons and links
- Primary: pill, solid burnt orange #C4511A to mustard #E8A928 gradient, dark espresso text #15100C bold (keep AA contrast), lift + warm glow on hover, pressed state. Disabled: flat walnut, muted text.
- Secondary/links: cream text, brass underline, mustard on hover.

## 7. Progress
- 10px track #2A1F17, fill is the orange-to-mustard gradient with a slow stripe sheen. Indeterminate shimmer keeps its current behavior (full track, 1.5s, off under reduced motion), recolored.

## 8. Accessibility
- Grey text stays 13px/18px. Focus rings: 2px mustard outline with 2px offset. WCAG AA on every text color. Respect prefers-reduced-motion.

When done, run tests and publish to the same stitch-m4b.grok.me site.
