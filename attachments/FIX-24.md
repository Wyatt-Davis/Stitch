# FIX-24: Auto chapters status line — new copy, Audible link, "Use Different Link"

Replace the muted line under the chapter list (shown after a likely match) with two parts:

**Line 1:** `Chapter names sourced from Audible` where **Audible** is a link (new tab, rel="noopener") to the exact listing used: `https://www.audible.com/pd/{ASIN}` (use the matching regional domain if a region other than us was used). After it: ` · Use Different Link · Convert to Numbered Chapters`
- Remove "Found chapter names for … read by …" and "We'll check they fit while making it." entirely.
- "Convert to Numbered Chapters" replaces "Use Chapter 1, Chapter 2… instead" (same behavior: one click → Chapter 1, Chapter 2…; undoable).

**Line 2 (stats):** `19 chapters · 11h 48m · 324 MB` = chapter count · total length (h m, or m s under 1 h) · estimated M4B size (bitrate × length, rounded like "324 MB" / "1.2 GB"). Show this stats line whenever files are in the list, not only after a match (counts = current chapter count). Remove the old "{n} chapters from {m} files" wording.

**"Use Different Link":** clicking it reveals an inline input in place of line 1 (same row, no dialog): placeholder "Paste an Audible link", buttons "Use" and "Cancel"; Enter submits, Esc cancels.
- Accept any Audible URL or bare ASIN: extract `/(B0[0-9A-Z]{8}|\d{9}[\dX])/i` from the path; detect region from the domain (audible.co.uk → uk, .ca, .com.au, .de, .fr, else us).
- Fetch `https://api.audnex.us/books/{ASIN}/chapters?region=…` directly (no relay needed). Apply with the same folding rules as auto. Skip the runtime prefilter (the user chose it) but still run the length check and post-encode final check; if the length is off by more than the threshold, still apply names but show the line "Length doesn't match this listing, so chapters may be off." in place of line 1's status with the links still available.
- Invalid link / not found / offline → inline error under the input: "Couldn't find that book on Audible." Keep the input open.
- Also offer "Use Different Link" when auto lookup found nothing (as the only link on line 1: "No chapter names found · Use Different Link"), but only after title and author are set; otherwise show nothing.
- A manually chosen link always replaces auto names, but never overwrites names the user typed by hand.

Update tests: link href uses the chosen ASIN; stats line format; Use Different Link parses audible.com/pd/…/B00RDN62Z4?ref=x, audible.co.uk URLs, bare ASIN; invalid link shows error; Convert to Numbered Chapters reverts.

Add tests. Change nothing else.
