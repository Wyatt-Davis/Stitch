# FIX-68: Pasted links: tolerate edition-length differences, Enter submits, clear the field on a wrong-book error

Apply on top of FIX-67 (live main-BBJOYB_X.js). The function names below come from the last saved source (FIX-64 build). Find the same code by the quoted strings. Everything is generic: no title, author, narrator or ASIN literals outside test fixtures.

## 1. Pasted link wrongly rejected as "a different book"
### What happens today (paste-link handler `Ta(...)`, `failure: 'different-book'`, message `ba()`)
1. `Er(totalSeconds, remote)` calls `br()`, which allows only `yr()` = max(3 s, 0.1 %) between the files and Audible's runtime. That's about 35 s for a 9h 45m book. Anything wider sets `lengthMismatch: true`.
2. When `lengthMismatch` is true, the handler fetches the book and calls `ni(bookTitle, audibleTitle, audibleSubtitle)`. That check passes only if the normalised title equals Audible's title, or title + subtitle, or a pre-colon form, and the pre-colon form is only allowed when Audible has **no subtitle**. Many Audible listings carry long marketing subtitles, so a correct link fails here.
3. The rejection message `ba()` then quotes the two **durations** ("9h 44m on Audible; your files are 9h 46m"), even though the deciding factor was the title. To the user it reads as if 2 minutes were the problem.

Checked against the data (Audnexus, us region) for the reported listing: runtime 35,066 s (9h 44m 26s), brand intro 1.5 s, outro 3.2 s, 23 chapters (Opening Credits, Chapter 1 … Chapter 19, a "Part One…" marker, End Credits), and a long marketing subtitle. The files run 9h 46m, so the gap is about 100–150 s (0.3–0.4 %). That's more than the 35 s exact tolerance, so the title check decided, and it failed on the subtitle.

### Fix
Use three duration bands. `gap = |files − audibleRuntime|`, measured against the larger of the two.

| Band | Condition | Behaviour |
|---|---|---|
| A, exact | `br()` passes (today's max(3 s, 0.1 %)) | Unchanged: exact chapter times. |
| B, same book, other edition or rip | gap ≤ **max(600 s, 5 %)** | **Never reject on duration.** Reject only if the loose title check below fails while the files have a book title. Otherwise accept through the timing-adjusted path. |
| C, large gap | gap > max(600 s, 5 %) | Today's rule: reject as a different book if the title check fails. If titles match, try the adjusted mapping (`yi`); if that fails, show the existing "That edition's chapters didn't line up" error. |

**Why max(10 min, 5 %).** Copies of the same recording differ by seconds to a few minutes: retailer brand intros and outros (1–60 s), extra publisher credits, silence trimming by rippers or Libby/OverDrive exports, and splitting and re-joining parts. That is usually under 1–2 % and well inside 5 %. On short books the 10-minute floor stops a few minutes of credits from counting as large. A different recording of the same text (another narrator or an abridgement) usually differs by 10–20 % or more, and abridged editions are filtered separately. Duration alone can't tell two books apart, which is why band B still runs the title check.

**Loose title check (bands B and C).** Normalise both sides with the existing `qr()` (drop "(Unabridged)", text after `:`, `—`, `–` or ` - `, and "Book N"). Also drop bracketed groups `(…)`/`[…]` that contain a digit or the words series, book, volume or vol. Then it passes if any one of these holds:
- the strict `ni()` passes, or
- `qr(bookTitle) === qr(audibleTitle)` even when Audible has a subtitle, or
- every token of the shorter normalised title is in the longer one, with at least one token. Reuse the token-set logic of `ei()`.

If the files have no book title, band B accepts. A same-series different book (another title by the same author) still fails, because the title tokens differ.

**Mapping in band B.** Use the existing adjusted path, `yi({ remote, totalSeconds, fileDurations, fileTitles, pauses })`. If `yi` returns null, fall back to proportional placement:
1. Remove the brand intro from each start and scale by `filesTotal / (runtime − intro − outro)`.
2. Snap each start to the nearest detected pause within `xr(start)` when pauses are available.
3. Drop chapters that land at or past the end. The first start is 0.

Mark the match `adjusted: true` (plus `approximate: true` when snapping wasn't possible), so the line shows the existing "(different edition, timing adjusted)" or "(timing may be approximate)" suffix. Don't change the online auto-lookup gates (FIX-60 to FIX-63). This applies only to links the user pastes.

**Honest message.** In band B the only possible rejection is a title mismatch. Show `That link is a different book ("<Audible title>" on Audible; your files are "<book title>").` and truncate each title to 60 characters with "…". Keep the duration wording of `ba()` for band C only, when it was the size of the gap that caused the rejection.

## 2. Enter in the paste-link field
Pressing Enter in the link input (`.lookup-form input`) must do exactly what clicking the check button ("Use this link", `hi()`) does: the same handler and the same guards (ignored while submitting or while making). Keep the `<form onSubmit>`, and also add an explicit `onKeyDown`: on `Enter`, when not `e.isComposing` and without Shift, Alt, Ctrl or Meta, call `e.preventDefault()` and `hi()`. One Enter press must call `hi()` exactly once; guard against the form submitting and the keydown firing at the same time. Escape keeps cancelling.

## 3. Clear the field on a wrong-book error
When `hi()` gets `failure === 'different-book'`, set the input to empty (`gt('')`), keep the field open and focused, and keep the error line visible below it. Today `pi()` selects the old text instead. The "Add a link to the right one." button in the error focuses the empty field. Typing or pasting a new link removes the error, as it does today. Other errors keep today's behaviour: "Invalid link" and "That edition's chapters didn't line up…" still select the text so it can be edited.

## Tests
Use real Audnexus responses where reachable, otherwise recorded JSON from them. No synthetic audio is needed: these are lookup and UI tests, and file durations can be set directly.
1. **Band B accept (reported case).** Files total 35,160 s (9h 46m). Paste `https://www.audible.com/pd/<slug>/B0CP4HLN95?srsltid=…` with a recorded response (runtime 35,066,137 ms, 23 chapters, long subtitle).
   - Book title variants to try: the bare title, the title plus "(Series 1)", "Title: Series, Book 1", and "Series 01 - Title". All are accepted.
   - The line shows "Chapter names found on Audible" with a timing suffix. 23 or fewer chapters are applied, starts rise steadily, the first start is 0, and the last start is under 35,160 s.
   - No "different book" error appears.
2. **Band B title mismatch.** The same response with book title "Unrelated Words Here": rejected with `That link is a different book ("Slow Horses" on Audible; your files are "Unrelated Words Here").` No durations appear in the message.
3. **Same author, different book within band B.** Any two real listings by one author with runtimes within 5 % but different titles: rejected (title).
4. **Band C.** Files 9h 46m against a listing whose runtime differs by more than 5 % and more than 10 minutes (for example 7h 30m) with a different title: rejected with the duration-wording message. Same title, gap 15 %: the adjusted mapping is attempted, or "That edition's chapters didn't line up…" appears.
5. **Band A unchanged.** A gap of 20 s gives exact chapter times with no timing suffix.
6. **Boundaries.** For files of 3600 s: a gap of 599 s is band B and 601 s is band C, so the floor applies. For files of 36,000 s: 1799 s is band B and 1801 s is band C, so 5 % applies.
7. **Enter.**
   - Open Add a link, type or paste a valid link, and press Enter: `hi()` runs exactly once, the same as clicking the check (spy or network count = one book or chapters request set).
   - Enter with an empty field gives the same result as clicking the check on an empty field.
   - Enter while submitting does nothing.
   - Enter during IME composition does nothing.
   - Shift+Enter does nothing.
8. **Field cleared on wrong-book.** After test 2's rejection, `input.value === ''`, the input has focus, the error line is visible, and the add-link field is still open. Pasting a new link and pressing Enter works. After an "Invalid link" error the text is kept and selected, as today.
9. **Regression.** The FIX-50 to FIX-67 suites pass, including the bg, bguk, bggen and badasin link tests and the real Remains files (markers line, 8 chapters, 8h 8m).
10. **Code check.** No title, author, narrator or ASIN literals outside test fixtures.

## Acceptance
All tests pass.
