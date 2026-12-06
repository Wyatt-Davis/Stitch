# FIX-59: Shorten the no-names line

## Change
Wherever the app shows the line "Chapter breaks matched to pauses. No chapter names found online.", show exactly:

**No chapter names found online**

(no trailing period). Apply this to every path that produces that line, for all books.

## Keep unchanged
- The existing actions after the line (e.g. "Add a link") and, when Audible couldn't be reached, the "Couldn't reach Audible for chapter names. Try again" addition.
- Chapter rows, break positions, and the rule that a "Chapter names found on …" line never appears over generic names.
- No Audible link on this line.

## Tests
- Update existing tests that assert the old wording to assert "No chapter names found online".
- Add a test that the old string "Chapter breaks matched to pauses" no longer appears anywhere in the UI output.

All existing tests pass.
