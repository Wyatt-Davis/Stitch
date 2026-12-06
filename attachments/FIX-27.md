# FIX-27: Subtitle + Audible cover fallback

1. Subtitle text exactly: "Convert MP3s to M4B | Automatic chapter names | Files stay on your device". Render the "|" separators in the muted color with a little horizontal space; keep one line at ≥ 768px. Update offline stitch.html too.
2. **Cover from Audible:** when chapter names come from an Audible listing (auto or "use a different link") and the user has NOT provided a cover (no embedded cover art in the MP3s, no cover image file dropped, none picked), fetch the listing's cover: `GET https://api.audnex.us/books/{ASIN}` → `image` (m.media-amazon.com, CORS `*`). Use it as the cover (show in the thumbnail, embed in the M4B). Prefer a larger size if available by replacing a size suffix like `._SL500_` / using the base `.jpg`. Never replace a cover the user provided. If the listing changes (different link) and the current cover came from Audible, replace it with the new listing's. "Convert to numbered chapters"/clearing the lookup removes an Audible-sourced cover. Fetch failure → no cover, no error.

Add tests. Change nothing else.
