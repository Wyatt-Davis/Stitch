# FIX-64: Show "(wrong chapter names?)" only when online chapter names were applied

Apply this on top of FIX-63 (live build main-CMK9GPjH.js). This is a UI-only change; lookup logic does not change. Nothing here may depend on a particular book.

## Request
When "No chapter list online for this edition, so chapters use your file names." is shown, the "(wrong chapter names?)" button must not appear. The same goes for any status line where no online chapter names were applied.

## Current behaviour (status-line branches in the lookup line render)
| Branch (condition) | Line text | Button today | Required |
|---|---|---|---|
| `F.match.breaksOnly` (X icon) | "No chapter names found online." + Add a link (+ "Couldn't reach Audible… Try again") | hidden | hidden (unchanged) |
| `F.match.countMatched` | "Chapter names found online (from another edition, matched by chapter count)." | shown | **shown** |
| `Ti` (`placedAtPauses`, Hoopla, MusicBrainz) | "Chapter names found on <platform>." / "(from another edition)." | shown | **shown** |
| `F.match.origin === 'files'` | "No chapter list online for this edition, so chapters use your file names." + Add a link (+ Find chapter breaks) | shown | **hidden** |
| `F.match.origin === 'recording'` | "Chapters placed at pauses in your recording." | shown | **hidden**, replaced by an "Add a link" link button (same `Z` handler) so the user can still paste an edition link |
| `F.match` (Audible exact/aligned) | "Chapter names found on Audible." / "(from another edition)." (+ timing note) | shown | **shown** |
| Misaligned / not-found / failure lines (`mo`) | "Found the book, but…", "No chapter names found online.", etc. | not rendered | not rendered (unchanged) |

## Fix
1. Remove the trailing `(wrong chapter names?)` button from the `origin === 'files'` branch. "Add a link" and "Find chapter breaks" stay as they are.
2. In the `origin === 'recording'` branch, replace the `(wrong chapter names?)` button with `Add a link`: `className: 'link'`, same `onClick` (`Z`), and disabled while `s === 'making'`.
3. Make the rule explicit so later branches follow it. Render the button only when the applied chapter titles came from an online source: `match` is set, `!match.breaksOnly`, and `match.origin` is not `files` or `recording`. Exact Audible matches can have `origin` undefined, so do not require an allow-list. Put this in one helper, for example `showsOnlineNames(match)`, and use it in every branch.
4. Nothing else changes: wording, icons, links, tooltips, Undo, edit mode and lookup.

## Tests
1. **File-names fallback** (no edition, `origin: 'files'`, with and without `offerBreaks`): the line shows the fallback text, "Add a link" and (when offered) "Find chapter breaks". There is **no** element with the text "(wrong chapter names?)".
2. **After Find chapter breaks** (`origin: 'recording'`): the line shows "Chapters placed at pauses in your recording." and an "Add a link" button that opens the add-link field. There is **no** "(wrong chapter names?)".
3. **X line** (`breaksOnly`, with and without `namesUnreachable`): there is no "(wrong chapter names?)", and "Add a link" and "Try again" behave as before.
4. **Online names keep the button.** For an Audible exact match, an Audible borrowed-names match "(from another edition).", a timing-placed match (`placedAtPauses`), a count-matched match, and a Hoopla match, exactly one "(wrong chapter names?)" button shows, and clicking it opens the add-link field.
5. **Transition.** When a lookup ends in the file-names fallback and the user then pastes a working Audible link, the button appears. When the user clicks Find chapter breaks from the fallback, the button stays hidden.
6. **Helper unit test.** `showsOnlineNames` returns true for origin audible, hoopla, musicbrainz or undefined (exact Audible match) when not breaksOnly, and false for files, recording, any breaksOnly match, and a null match.
7. **Code check.** There are no title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
Each test above passes, and all existing tests (FIX-50 to FIX-63) pass.
