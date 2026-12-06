# FIX-35: Regression — exact matches must use tier 1

Since FIX-33, The Buried Giant (17 MP3s, total 708.7 min, narrator David Horovitch) is matched as "different edition, timing adjusted". It gets 17 names, one per file. Before, it got 19 Audible chapters starting with "Opening Credits".

That's wrong. The relay returns the exact edition in every region: us B00RDN62Z4, uk B00SNO0N4S, ca B0784QHVFW and au B00SNVP6L6, all with runtimeMin 708 and narrator David Horovitch.

Find the cause and fix it. Requirements:
- Tier 1 runs first, over ALL merged candidates within 1 min of the runtime, in this order: us first, then narrator match, then the other regions. If one candidate's chapters fail the length or snap check, try the next runtime-matching candidate before dropping to tier 2.
- Skip candidates with runtimeMin 0, empty narrators, or no authors. The ca results include several of these.
- Tier 2 and the "(different edition, timing adjusted)" note appear only when no tier-1 candidate passes.
- Check whether the merge or de-duplication drops or reorders the us result, whether the runtime is compared in minutes vs ms or s, and whether tier-2a count matching is short-circuiting tier 1.

Add a regression test using the real Buried Giant data: 17 files totaling 708.7 min and the Audnexus chapters for B00RDN62Z4. Expect tier 1, 19 chapters, the first named "Opening Credits", and no "different edition" note.

Keep all tests passing. Change nothing else.
