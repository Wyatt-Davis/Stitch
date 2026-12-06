# FIX-50: Portrait covers get rejected with permanent warnings, "the book" isn't linked, and the logo touches the top once files are added

Reproduced on the live site (bundle `main-DCnzCkhP.js` / `app-Cih_DsbJ.js`, CSS `main-DcJ0-UZn.css`, FIX-49 live) on 2026-11-24. Fix all three, add the tests, and change nothing else.

## 1. Portrait/landscape images are rejected as covers and leave stacked, permanent "too tall" lines (P2)
- **Repro:** at 1280 px choose `qa/bh3/corpus/remains_wyatt` (9 MP3s of The Remains of the Day plus `The Remains of the Day-Cover.jpg` 510×680 and `The Remains of the Day.jpg` 120×160).
- **Actual** (`qa/bh3/r50/cover-notices-1280.png`):
  - The cover box stays on the dashed "Add cover" placeholder, so no cover is used at all, even though Audible matched the book ("Chapter names found on Audible").
  - Under "Covers", both images appear as thumbs, followed by two permanent lines: "Didn't use The Remains of the Day-Cover.jpg as the cover because it's too tall." and "Didn't use The Remains of the Day.jpg as the cover because it's too tall." They're still there after 30 s.
- **Cause:**
  - `A = 1.25` with `j(w,h) = max/min <= A` is used as a hard filter in the cover picker `xe()`. Every non-square image is dropped from `n`. If more than one distinct image exists, `xe()` returns `null`, so no cover is chosen.
  - The other-images builder tags these images `skipped: 'not-square'`. Then `Xi = Hi.filter(e => e.skipped === 'not-square' && e.name)` renders one `<p class="why">` per image through `Le()`, with no dismissal.
- **Fix (design):**
  1. **Accept any aspect ratio.** Remove the `j()` filter from cover selection. `j()` may stay only to decide whether fitting is needed.
  2. **Fit to square automatically.** When the chosen image's aspect ratio isn't within 1.02, render it onto a square canvas of side `min(max(w,h), 2400)`, which is the existing `M`:
     - Background: the same image scaled to cover the whole square, blurred (`filter: blur(side*0.04px)`) and darkened about 25%. If canvas filters aren't available (Safari < 18), fill with the average colour of the image's outer 4% border.
     - Foreground: the original image scaled to fit (full height for portrait, full width for landscape), centered, with no crop.
     - Encode as JPEG q≈0.9. Use this one square result for the preview `.cover img`, for the "Use this cover" thumb (thumbs may keep showing the original), and for the embedded `covr` atom.
     - Do it in the existing image step (where `we()` resizes), so the worker gets square bytes. Keep the original bytes unchanged in memory so the user can pick again.
  3. **Pick the best image automatically.** Order:
     - dropped file named `cover|folder|front…` (existing `be` regex, extended to match a name *containing* `cover`, e.g. "The Remains of the Day-Cover.jpg");
     - otherwise the embedded front cover;
     - otherwise the Audible cover when the lookup matched;
     - otherwise the dropped image with the largest pixel area.
     - Within one tier, prefer the one closest to square, then the larger one.
     - Images under 300 px on the short side rank last and are used only when nothing else exists.
     - For the repro, "The Remains of the Day-Cover.jpg" is chosen and shown square.
  4. **No persistent warnings.** Delete the `Xi` / `p.why` / `Le()` rendering. Every other image stays a plain "Use this cover" thumb without explanation, since nothing is "rejected" anymore. Only images that can't be decoded at all count as skipped. Show them as **one** quiet line inside `.alts`, e.g. "1 image couldn't be read." (plural "2 images couldn't be read."), with `role="status"`. It fades out after 6 s and doesn't return until new files are added. It never shows one line per file.
  5. **A cover always shows when one is available.** If every dropped image fails to decode and the Audible lookup matched, use the Audible cover. The placeholder "Add cover" appears only when there is truly no image.
- **Tests:**
  - Unit: fitting 510×680 gives 680×680 output. The centre column (pixels x 85–595) equals the scaled source, and the side bands aren't transparent or black. 680×510 gives 680×680. 1000×1000 is returned unchanged with no re-encode.
  - Unit (picker): with [`The Remains of the Day.jpg` 120×160, `The Remains of the Day-Cover.jpg` 510×680], the picker returns `-Cover.jpg`, and `null` is no longer possible when any decodable image exists.
  - UI (remains_wyatt repro): `.cover img` is visible with `naturalWidth === naturalHeight`. `document.querySelectorAll('.alts .why').length === 0`. No text containing "too tall" or "too wide" appears anywhere. Both thumbs are present. Clicking the other thumb swaps the cover, also square.
  - UI: one corrupt `.jpg` plus one valid portrait image shows exactly one status line "1 image couldn't be read." It's gone after 7 s.
  - Output: the made `.m4b` has a square `covr` (read it back with the existing mp4 parser in the tests).
  - Remove or update the existing tests that expect the "too tall/too wide" copy or `skipped: 'not-square'`.

## 2. "the book" in the misaligned lookup line should link to the book that was found (P3)
- **Repro:** at 1280 px choose `qa/corpus20/b11_dune_short` (any book that matches by title but whose Audnexus chapters don't line up).
- **Actual** (`qa/bh3/r50/didnt-line-up-1280.png`): "Found the book, but its chapters didn't line up with your files. Add a link to your edition." is all plain text. Only "Add a link" is a button.
- **Cause:** `lookup` returns `{ match: null, failure: 'misaligned' }`. The `misaligned: i` flag in the candidate loop (`f()`) is a boolean, so the ASIN and region of the candidate that failed alignment are discarded.
- **Fix:**
  - In `f()`, when `tr()` (or the tier-1 aligner) fails for a candidate, record the first such candidate as `misalignedBook = { asin, region, title }`. For tier-1 candidates, the region is `t.region`. In the adjusted loop, it's the `r` already computed. Return it with the failure: `{ match: null, failure: 'misaligned', book: misalignedBook }`. Pass it down to the lookup-line component (the one that renders `lookup-copy`).
  - Render the sentence as: `Found ` + `<a class="link" href="https://{pn[region]}/pd/{asin}" target="_blank" rel="noopener noreferrer">the book</a>` + `, but its chapters didn't line up with your files. ` + existing "Add a link" button + ` to your edition.` Use the existing `pn` host map (us/uk/ca/au/de/fr), defaulting to `www.audible.com`.
  - Give the anchor `title="{book title} on Audible"` and the same `.link` styling as the "Add a link" button (same colour, underline and focus ring). It must not be disabled while the lookup is busy.
  - If no ASIN was recorded, keep the plain text exactly as today.
  - The other two variants ("Audible has no chapter list…", "Couldn't find this book…") don't change.
- **Tests:**
  - Recorded fixture for Dune, where the relay returns B002V1OF70 (us) and Audnexus chapters don't line up. The line contains `a.link` with text "the book", `href === 'https://www.audible.com/pd/B002V1OF70'`, `target === '_blank'` and `rel` containing `noopener` and `noreferrer`. "Add a link" is still a `button`.
  - A uk-region candidate gives `https://www.audible.co.uk/pd/<ASIN>`.
  - A misaligned failure with no candidate ASIN renders no anchor.

## 3. No space above the Stitch wordmark once files are added (P2)
- **Repro:** add any folder at 1280, 1440 and 390 px and measure `.wordmark` `getBoundingClientRect().top` (`qa/bh3/r50/r50.json`):

  | Width | Empty state | Files added |
  |---|---|---|
  | 1280 px | 94 px | **0 px** |
  | 1440 px | 91 px | **0 px** |
  | 390 px | 74 px | **12 px** |

  The glyphs touch the top edge of the window (`qa/bh3/r50/files-1280-top.png`, `files-1440-top.png`, `files-390-top.png`; empty state for comparison: `empty-1280.png`, `empty-390.png`).
- **Cause:** in the files-added state, `.top` has `padding: 0 52px` and `justify-content: safe center`, with nothing above it. `.bindery.has-list > .wrap { margin-top: 32px }` only spaces the card *below* the logo. The only top padding is `max(12px, env(safe-area-inset-top))` at `width<=420px` / `height<=700px`.
- **Fix:**
  - Add `.bindery.has-list .top { padding-top: max(32px, env(safe-area-inset-top)); }` (desktop, keeping `52px` left/right).
  - In the `width<=480px` block, use `.bindery.has-list .top { padding-top: max(20px, env(safe-area-inset-top)); }`. In the `width<=420px` block, replace the existing 12 px with 20 px.
  - In `height<=700px`, keep 12 px for the empty state but use at least 16 px for `.has-list`.
  - The spacing must hold while the list scrolls. If the header scrolls away with the content, that's fine, but at scrollTop 0 the gap must be there. The empty state doesn't change.
- **Tests (Playwright, files added, scrollTop 0):**
  - `.wordmark` top ≥ 28 px at 960, 1280 and 1440 px.
  - Top ≥ 18 px at 390 and 320 px.
  - Top ≥ 14 px at 1280×680.
  - The wordmark's text-shadow isn't clipped: the `.top` box and its ancestors don't clip at y < 0.
  - Distance from the wordmark bottom to the card top is unchanged (±2 px) from today.
  - Empty-state wordmark top is unchanged (±2 px) at 390, 1280 and 1440 px.

## Acceptance
Each test above passes, and all existing tests pass.
