# FIX-55: Audible links that always resolve, plus a multi-step Undo next to Edit

Apply this **on top of FIX-54** (live build `app-UC413aue.js`). Minified names (`fr`, `pr`, `li`, `Or`, `kr`, `Ar`, `jr`, `Mr`, `W`, `G`, `K`, `B`, `u`, `Un`, `Z`, `X`) are from that build and are only there to help you find the code. Fix both parts, add the tests, and change nothing else.

## 1. Audible link "invalid" (P1)

**Repro (Wyatt, 2026-11-24).** *The Remains of the Day* (his Simon Prebble copy) shows "Chapter names found on Audible." and he reports that the "Audible" link is invalid.

**What the app builds today.**
- `pr(match)` → `fr(asin, region)` → `https://${host}/pd/${asin}`, with `?ipRedirectOverride=true` only when `region !== 'us'`.
- For this book, the pause step either matches the Smith edition or borrows its names (FIX-52 part 1), so the link is always `https://www.audible.com/pd/0593209699`. The relay returns these Audible candidates: us 0593209699 (Nicholas Guy Smith, 563 min); uk B008PTT3N8, ca B07BDQP3RF and au B00FEZ3UAI (all Dominic West, 425 min). `/alt` returns nothing for this book.

**Measured (from US IPs; box and fetch service).**

| URL | Result |
|---|---|
| `https://www.audible.com/pd/0593209699` | 200 → `/pd/The-Remains-of-the-Day-Audiobook/0593209699`, narrated by Nicholas Guy Smith |
| `https://www.audible.com/pd/0593209699?ipRedirectOverride=true` | 200, same page |
| `https://www.audible.co.uk/pd/B008PTT3N8?ipRedirectOverride=true` | 200, the West page (503 "Whoops." during bursts) |
| `https://www.audible.ca/pd/B07BDQP3RF?ipRedirectOverride=true` | 200, the West page |
| `https://www.audible.com.au/pd/B00FEZ3UAI?ipRedirectOverride=true` | 200, the West page |
| `https://www.audible.ca/pd/B07BDQP3RF` (no override, US visitor) | redirected to the audible.com home page (the FIX-52 bug) |
| `https://www.hoopladigital.com/title/12009368` | 301 → `/audiobook/12009368`, 200 |

**Cause.**
- Audible geo-redirects any visitor whose IP country differs from the store's to that country's home page. FIX-52 added `ipRedirectOverride=true` only to non-US stores, so `audible.com` links still break for anyone browsing from outside the US, including through a VPN or iCloud Private Relay egress. That is the same symptom as the earlier .ca report.
- The link also gives no hint that it opens a *different* edition (Smith, not Prebble), so a correct page still looks wrong.

**Fix.** One link builder used everywhere: the source line, "the book" in the misaligned line, and any link parsed from "Add a link".
- `fr(asin, region)`: always return `https://${Vn[region]}/pd/${asin}?ipRedirectOverride=true`, **including `us`**.
- Link a product page only when the ASIN matches `/^[A-Z0-9]{10}$/`, the region is a key of `Vn`, and the Audnexus book/chapters fetch for that exact `asin` + `region` succeeded in this lookup. The candidate you link must be the one whose names are shown (for borrowed names, the names edition).
- Otherwise link the store's search page: `https://www.audible.com/search?keywords=${encodeURIComponent(title + ' ' + author)}&ipRedirectOverride=true`. Never output a bare `/pd/` without a valid ASIN.
- Hoopla: link `https://www.hoopladigital.com/audiobook/${id}` (canonical; `/title/` only redirects there). MusicBrainz: `https://musicbrainz.org/release/${mbid}` only when `mbid` is a UUID; otherwise plain text.
- Give the platform link a `title` (tooltip) and matching `aria-label`: "{title}, narrated by {narrator} (opens Audible)". Example: "The Remains of the Day, narrated by Nicholas Guy Smith (opens Audible)". The visible text stays "Chapter names found on Audible." (FIX-53).
- Keep `target="_blank"` and `rel="noopener noreferrer"`.

## 2. Undo next to Edit (P1)

**Request.** "Add an undo button next to edit if a change is made, including reordering them."

**Today.** The Chapters toolbar (`list-toolbar` → `toolbar-actions`) shows `Edit`, which becomes `Delete All` plus a Done icon in edit mode. The only undo is the 5 s "Removed. Undo" / "Chapter marker removed. Undo" toast (`X`, `Or`), which covers one removal only.

**Build.**
- **History stack.** Before every user change, push a snapshot of the editable state: rows (`W.current`, including `included` and order), the lookup state (`G.current`: titles, match chapters, source) and `K.current`, title, author, narrator, year, `coverId`/`coverChosen` and the image list. Store references, not deep copies of audio; rows and images are immutable objects. Cap at 50 entries, dropping the oldest.
- **Changes that push:**
  - drag-reorder of files or chapters (`jr`), and keyboard reordering
  - remove file (`kr`) and remove chapter marker (`Ar`)
  - chapter title edits (row edit or `wi`)
  - title, author, narrator and year edits
  - cover pick or removal
  - Delete All (`Mr`)
  - "Use these chapter names (replaces your edits)", Add a link, Find chapter breaks
  - adding more files
- **Typing coalesces:** one entry per field per edit session (on focus, or after 1 s of no typing), not one per keystroke.
- **Not pushed:** automatic lookups, progress updates, and anything the app does on its own.
- **Undo** pops one entry and restores it exactly, in one render:
  - Bump the lookup generation (`q.current += 1`) so an in-flight lookup can't overwrite the restored state.
  - Keep `K.current` from the snapshot so no new lookup starts.
  - Announce through the existing live region (`F`): "Undid move.", "Undid rename.", "Restored." and so on.
  - Multiple presses walk back through history in order.
- **Button.**
  - A `text-btn` labelled "Undo", placed immediately left of `Edit` (and left of `Delete All` in edit mode), in the same `toolbar-actions` group.
  - Rendered **only** when the history is non-empty.
  - Hidden while `making`; disabled while `done` if rows are locked.
  - No layout shift for Edit: reserve no space when hidden, and the toolbar stays on one line at 320 px.
- **Toast.** The existing toast's "Undo" calls the same undo, which pops that removal's entry. Keep the 5 s toast; it no longer owns separate state.
- **Keyboard.**
  - Cmd+Z (macOS) or Ctrl+Z performs Undo when focus is **not** in an `input`, `textarea`, `[contenteditable]` or the lookup form, so native text undo still works there.
  - Cmd+Shift+Z / Ctrl+Y are not required.
- **Clearing.** History clears when a new set of files replaces the list from empty, after a successful "Make M4B" download, and on page reload. Delete All is undoable.

## Tests
- **Link builder (unit):**
  - `fr('0593209699','us')` → `https://www.audible.com/pd/0593209699?ipRedirectOverride=true`.
  - `fr('B07BDQP3RF','ca')` → `https://www.audible.ca/pd/B07BDQP3RF?ipRedirectOverride=true`.
  - Invalid ASIN (`''`, `'123'`, `'abc def'`) → search URL `https://www.audible.com/search?keywords=The%20Remains%20of%20the%20Day%20Kazuo%20Ishiguro&ipRedirectOverride=true`.
  - Hoopla `{id:'12009368'}` → `https://www.hoopladigital.com/audiobook/12009368`.
  - MusicBrainz non-UUID → no link.
- **Link selection (unit):**
  - Borrowed names (West timing, Smith names) link Smith `0593209699`/us.
  - A candidate whose Audnexus fetch failed is never linked.
  - Tooltip is "The Remains of the Day, narrated by Nicholas Guy Smith (opens Audible)".
- **DOM:** every `a[target=_blank]` has `rel` containing `noopener` and `noreferrer`, and every Audible `href` contains `ipRedirectOverride=true`.
- **Undo (component):**
  - No Undo button on load or after files are added and the lookup finishes.
  - Drag file 1 → 3: Undo appears; click → original order, titles and starts restored; Undo disappears.
  - Rename chapter 2 (typing "Foo" = one entry), reorder, then remove a file: three Undos restore in reverse order.
  - Edit title and author, change the cover, then Undo ×3 → originals.
  - Delete All → Undo restores rows, cover, title and author.
  - The toast's Undo and the toolbar Undo pop the same entry (the stack length drops by 1).
  - Cmd+Z / Ctrl+Z on the page undoes. In the title input it doesn't trigger app undo.
  - An Undo during an in-flight lookup keeps the restored state after the lookup resolves.
  - The button is hidden while making, and history clears on reload.
  - At 320 px the toolbar doesn't wrap with Undo + Edit, nor with Undo + Delete All + Done.
- **Regression:** Buried Giant 19 chapters; Remains pause match keeps the Smith names; M4B output unchanged.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-54) pass.
