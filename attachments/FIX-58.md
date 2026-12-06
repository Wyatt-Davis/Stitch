# FIX-58: Generic-name guard on every match path

Apply this on top of FIX-57 (live build main-qs4GoTpq.js). Nothing here may depend on a particular book, author, narrator or ASIN.

## Repro
1. **Only the foreign edition is generic.** Load The Buried Giant (Kazuo Ishiguro) when the relay returns only the UK edition B00SNO0N4S. Its Audnexus chapters are "Chapter 1"…"Chapter 17".
   - Result: "Chapter names found on Audible. (different edition, timing adjusted)", with rows Chapter 1…17.
   - The audible.com search link is correct.
2. **The same-edition US match is generic, and a descriptive edition exists.** Load the same book. The US edition (B00RDN62Z4) returns Opening Credits plus "Chapter k". The UK edition returns 17 descriptive titles with the same body-chapter count.
   - Result: "Chapter names found on Audible." with the generic US rows, and a /pd/B00RDN62Z4 link.
   - The descriptive names are never used.

## Cause
FIX-57's generic-name check and descriptive-first ordering run only on the fallback (relaxed-gate / transplant) path. Tier 1 (same edition, runtime within tolerance) and the tier-2 "timing adjusted" path accept the first edition that aligns. They set the "found" line without checking whether the titles are generic. They also skip any remaining descriptive candidates.

## Fix
1. Use one `isGeneric(titles)` helper everywhere. It treats titles as generic when, ignoring credits/intro/outro rows, at least 80% of the rest match /^(chapter|part|track|section|disc)?\s*[0-9ivxlc]+$|^(chapter|part)\s+(one|two|…|twenty[- ]?\w*)$/i.
   - Apply it to every candidate, on every tier, before the line or the link is chosen.
2. If the best aligned candidate is generic:
   - Try each descriptive candidate whose body-chapter count is within ±1, using the FIX-57 transplant (keep the aligned boundaries, take the descriptive titles).
   - If one fits, say "Chapter names found on Audible (from another edition)."
   - Link it per the FIX-57 rules: a /pd/ link only for a US edition, otherwise an audible.com search.
3. If no descriptive candidate fits:
   - Keep the aligned boundaries and the "Chapter 1…N" rows.
   - Show "Chapter breaks matched to pauses. No chapter names found online."
   - Don't show the Audible link. Never show "found" over generic titles.
4. Don't change descriptive tier-1 matches. The normal Buried Giant path stays at 19 rows with a /pd/B00RDN62Z4 link.

## Tests
- **UK-only generic edition (fixture: titles "Chapter 1…17", runtime off by 0.4%):** the honest line, no "found" text, no Audible link, rows Chapter 1…17.
- **US same-edition generic plus a descriptive foreign edition (same body count):** the descriptive titles land on the US boundaries, "(from another edition)" appears, and the link is an audible.com search, not /pd/.
- **US same-edition generic plus a descriptive edition whose count is off by more than 1:** the honest line and no link.
- **isGeneric unit tests:**
  - True for "Chapter 1", "Chapter One", "Part 3", "12" and "Track 04" (including with Opening/End Credits rows mixed in).
  - False for "Prologue / Chapter 1: Darlington Hall" and other descriptive sets.
- **Descriptive tier-1 regression:** unchanged line, rows and /pd/ link.
- **Code check:** no title, author or ASIN literals outside test fixtures.

## Acceptance
Each test above passes, and all existing tests (including FIX-50 to FIX-58) pass.
