# FIX-53: Shorter chapter-source line

## Change
Every chapter-source line that currently reads like "Chapter names from another edition on Audible, matched to pauses in your recording." (and the Hoopla / MusicBrainz variants) now reads:

**Chapter names found on [Platform].**

- Use the platform's name: Audible, Hoopla or MusicBrainz.
- Link the platform name to the matched edition's product page (new tab, `noopener noreferrer`). Keep FIX-52's URL rules: prefer US, add `?ipRedirectOverride=true` for non-US regions, and use plain text when there is no product ID.
- Use the same wording for same-edition and other-edition matches. Drop the "another edition" and "matched to pauses" phrasing.
- This includes FIX-52's borrowed-names line (names from one edition placed using another edition's timing). Show "Chapter names found on Audible." and link the edition the names came from.
- Leave the file-name fallback line, the "Find chapter breaks" result line and the "Found the book, but…" line unchanged.

## Acceptance
- Other-edition Audible match: shows "Chapter names found on Audible." with "Audible" linked.
- Hoopla and MusicBrainz matches: show "Chapter names found on Hoopla." and "Chapter names found on MusicBrainz."
- No visible text anywhere contains "another edition" or "matched to pauses".
- Update any tests that assert the old wording. All existing tests pass.
