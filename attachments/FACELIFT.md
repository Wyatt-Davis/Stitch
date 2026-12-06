Visual facelift for Stitch. Change ONLY the visual styling. Keep every behavior, every piece of copy, the error codes, the download link and "Download again" flow, the progress lines, the ETA logic, the reorder hint, the list cap and fade, and the footer licenses link exactly as they are. All existing tests must still pass.

1. Layout: center the main card vertically and horizontally in the viewport (min-height: 100dvh, flex centering). Keep a 24px padding on small screens so it never touches the edges, and let the page scroll normally when the card is taller than the screen.
2. Theme, modern with a 70s groove: a warm cream page (#FFF4E2) with a slow, soft animated gradient-mesh blob background behind the card, using three blurred radial blobs in tangerine #FF7A3D, mustard #FFC23D and a dusty pink-violet #C86BFA at low opacity. They drift on a 30s loop and stay static under prefers-reduced-motion. Add a very subtle grain noise overlay (an SVG feTurbulence data URI at about 6% opacity).
3. Card: a frosted panel (white at 72% with a 20px backdrop blur), 28px corner radius, a 1px warm border (#2B1B12 at 8%), and a soft layered shadow. Max width stays the same.
4. Wordmark: "Stitch" in a chunky rounded retro display font (Fraunces at weight 800 with the SOFT and WONK axes on, self-hosted via @fontsource-variable/fraunces), dark cocoa #2B1B12. Put a small wavy stitched underline under it (an SVG dashed sine path in tangerine). Body text stays Inter.
5. Drop zone: dashed 2px border styled like stitching (rounded dashes, tangerine at 50%), 20px radius. On drag-over it fills with a tangerine-to-mustard gradient tint, the border goes solid, and it scales to 1.01.
6. Primary button: a pill with a sunset gradient (tangerine to pink-violet), white bold text, a gentle lift and a stronger glow on hover, and a pressed state. Disabled is flat and muted. Secondary buttons and links use cocoa text with a tangerine hover underline.
7. File rows: rounded 14px chips on a warm off-white, with a mustard track-number badge in a circle. The drag handle highlights tangerine on hover. Rejected rows get a soft red tint with the existing error text.
8. Progress bar: a 10px rounded track; the fill is the sunset gradient with a slow moving stripe sheen. The indeterminate shimmer keeps its current behavior (full track, 1.5s, off under reduced motion), just recolored.
9. Dark mode via prefers-color-scheme: deep cocoa background #1A1110, card at #2B1B12 with 70% opacity, cream text, and the same accent colors slightly brighter.
10. Keep grey text at 13px with an 18px line height, keep visible focus rings (tangerine 2px outline with offset), and keep WCAG AA contrast on every text color.

When done, run the tests, then publish to the same stitch-m4b.grok.me site.
