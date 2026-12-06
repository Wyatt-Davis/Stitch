# FIX-26: Status line cleanup

1. **Duplicate stats:** the old "19 chapters · 11h 48m" line still shows under the new "19 chapters · 11h 48m · 340 MB" line. Remove the old one everywhere; keep only the new stats line.
2. **Wrapping:** in the 560px card, line 1 wraps mid-way and "Convert to Numbered Chapters" drops alone to the next row. Make each segment `white-space: nowrap` and lay out as:
   - Row 1: "Chapter names sourced from Audible"
   - Row 2: "Use Different Link · Convert to Numbered Chapters" (the actions)
   - Row 3: the stats line
   Same muted 13px style, 4px between rows, no layout shift when rows appear. On wide enough cards it's fine for rows 1 and 2 to stay separate; never break inside a segment.

Check at 560px card and 375px phone. Add tests. Change nothing else.
