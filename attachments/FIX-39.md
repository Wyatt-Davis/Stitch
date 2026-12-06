# FIX-39: A pasted link to the wrong book is accepted as a success (P2)

## Bug
The "(wrong chapter names?)" and "Add a link" inputs accept any Audible ASIN. When the Audible runtime doesn't fit the files (`lengthMismatch: true` from `Ln()`), Stitch applies the names anyway and shows "✓ Chapter names found on Audible".
- **Repro A:** a 22-min "Dune" (3 files), with the link `https://www.audible.com/pd/Dune-Audiobook/B002V1OF70` (21 h). The result is 3 rows named "Opening Credits", "Book One: Dune", "Chapter 1", and a ✓.
- **Repro B:** a 9h24m "Remains of the Day" (10 files), with the link `https://www.audible.com/pd/B002VA9SWS` (Hitchhiker's Guide, 5h51m). The result is 36 Hitchhiker chapter names with Hitchhiker timings on the wrong audio, and a ✓.

## Expected behavior
- **Fits:** if the linked edition's runtime matches the files (the same `bn()` tolerance as tier 1, including the intro/outro shift), apply it as now.
- **Same book, different length:** if the runtime doesn't match but the linked title normalizes to the current title, as in FIX-36, run the tier-2 logic (count match or proportional snap) on the linked chapters.
  - On success, show the ✓ line with "(different edition, timing adjusted)".
  - On failure, show "✗ That edition's chapters didn't line up with your files. **Add a link** to your edition."
- **Different book:** if the runtime doesn't match and the title doesn't match, don't apply anything. Show "✗ That link is a different book (5h 51m on Audible; your files are 9h 24m). **Add a link** to the right one."
- Keep "Invalid link" for malformed input, and keep the input open with the text selected in every failure case.

## Acceptance tests
1. The exact edition link (Buried Giant B00RDN62Z4 on Buried Giant files) gives tier 1 with 19 names.
2. Repro A gives the "didn't line up" ✗ and the rows stay "Chapter 1–3".
3. Repro B gives the "different book" ✗ with both durations, and the rows stay unchanged.
4. The UK link `https://www.audible.co.uk/pd/B008PTT3N8` on the UK Remains files gives tier 1 with 8 names.
5. "not a link" gives "Invalid link".

Keep all existing tests passing. Change nothing else.
