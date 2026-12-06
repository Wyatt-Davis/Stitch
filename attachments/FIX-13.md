# FIX-13: Stop the wordmark clipping on short or narrow screens, and keep chapter names readable at 320 px

**Bug:**
- When the screen is short or narrow (390×844 with a chapter list, 320×568, 1280×500, 960×500), the header is pinned to the very top. The "Stitch" wordmark (Shrikhand, `line-height: 1`) starts at `top: 0`, so the tops of "S", "t" and "h" are cut off by the `.bindery` scroll container. The subtitle also touches the card.
- At 320 px wide, the chapter name column is only 54 px, so every name from "Part 2" on shows as "Par…".

**Change:**
- Give the header at least `max(12px, env(safe-area-inset-top))` of top padding and the wordmark `line-height: 1.15`, so its glyphs never clip.
- Keep at least 12 px between the subtitle and the card. Don't change the current spacing on tall desktop screens such as 1280×800 and 1920×1080.
- Below 360 px wide:
  - Shrink the row's horizontal padding and gaps.
  - Drop the colored number badge to 22 px.
  - Let the duration use `font-size: 13px`.
  - Aim to give the name column at least 120 px.

**Tests:**
- At 320×568, 390×844 and 1280×500, the wordmark's bounding box top is ≥ 8 px.
- At 320×568, the subtitle-to-card gap is ≥ 12 px and the first 10 row names aren't truncated for "Part 10"-length names.
- At 1280×800, the layout is unchanged (snapshot).

Add tests. Change nothing else.
