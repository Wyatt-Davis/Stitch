# FIX-33: Chapter names for any edition, not just exact-runtime matches

Bug: The Remains of the Day (Kazuo Ishiguro) finds no chapter names. Audible's only edition (ASIN 0593209699, Nicholas Guy Smith, 563 min) is a different recording from the user's files, so the 1-minute runtime filter rejects it. Most users' files will come from other editions, rips, or libraries, so exact runtime cannot be required.

Make matching work in tiers, and stop at the first tier that passes:

1. **Exact (current behavior):** an edition within 1 min of the runtime. Use Audnexus offsets as today.
2. **Same book, different edition:** choose the best title + author match. Normalize both: lowercase, strip a leading "the/a/an", punctuation, subtitles, "(Unabridged)", and "Book N". Narrator is a tiebreak, then the closest runtime. Do not reject on runtime. Then fetch Audnexus chapters, drop Opening/End Credits, and fold chapters under 5 s.
   - **a. Count match:** if the number of uploaded files equals the remaining chapter count, put one name per file at the file boundaries, in order.
   - **b. Proportional:** otherwise, scale each Audnexus start offset by (user total duration ÷ Audible runtime). Snap each marker to the nearest pause of at least 1.5 s within ±max(60 s, 2% of total). Accept only if at least 80% of markers snap and stay in order. If not, try 2a-style naming at file boundaries when the counts are within ±1 (skip a credits-like file). Otherwise fall back.
3. **Fallback:** one chapter per file, named "Chapter N" (current).

Lookup query: send the relay "title author" with the author included. If there are no results, retry with the title only and then filter by author. Also query regions us, then uk, ca and au in parallel. Merge the results, de-duplicate by ASIN, and prefer us.

UI: keep the same found line. When the names came from a different edition (tier 2), append a small dim note after the link: "(different edition, timing adjusted)".

Tests:
- Remains of the Day at a runtime of 600 min: tier 2 finds 0593209699 and names "Prologue: July 1956: Darlington Hall" through "Chapter 7: Day Six - Evening: Weymouth".
- 8 files with 8 chapters after removing credits: count-match naming.
- A 9h50m total with synthetic pauses near the scaled offsets: proportional snapping passes.
- No pauses near the scaled offsets: falls back to Chapter N.
- An exact-runtime match still uses tier 1.

Keep all existing tests passing. Change nothing else.

## Failure messages (concise, always with a link prompt)
Whenever Stitch falls back to Chapter N, the ✗ line explains why in a few words and always ends with the "Add a link" hyperlink, which opens the Audible link input. Use exactly these messages:
- No Audible result for the title and author: "✗ Couldn't find this book on Audible. **Add a link** to the right book."
- Book found, but the chapters don't fit the audio (tier 2 failed): "✗ Found the book, but its chapters didn't line up with your files. **Add a link** to your edition."
- Book found, but Audible has no chapter list for it: "✗ Audible has no chapter list for this book. **Add a link** to another edition."
- Offline, or the relay/Audnexus errored or timed out (8 s): "✗ Couldn't reach Audible. **Add a link** or try again." Make "try again" a link that retries the lookup.
- No title entered: show nothing.
- The same messages apply after a pasted link fails (except a malformed link, which stays "Invalid link").
- The post-encode timing check fallback says: "✗ Chapters didn't line up, so Stitch used one chapter per file. **Add a link** to your edition."

Add a test for each message.
