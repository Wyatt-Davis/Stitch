# FIX-05: Validate cover images before using them

**Bug:**
- A truncated or corrupt `cover.jpg` is chosen as the cover and copied byte-for-byte into the M4B, so players show a broken image (ffmpeg reports "overread", PIL reports "image file is truncated").
- A CMYK JPEG is embedded unchanged, and many players show it wrong or not at all.
- WebP and HEIC covers in a dropped folder are silently ignored, and dropping one on the cover slot does nothing.

**Change:**
- Before an image can become the cover or appear under "Other covers", fully decode it (`createImageBitmap` or an `<img>` decode). If decoding fails, leave it out and show the existing-style note: "Couldn't read <name>, so it wasn't used as the cover."
- Re-encode the chosen cover to baseline RGB JPEG (quality about 0.9, long side ≤ 2400) whenever the source is CMYK, or anything other than a baseline RGB JPEG. Clean RGB JPEGs ≤ 2400 px can still pass through untouched.
- Accept `.webp` (and `.heic` where the browser can decode it) as cover sources: add them to the image extensions, the picker `accept` list and the cover-slot drop handler, then convert them to JPEG. If the browser can't decode one, show the same note.

**Tests:**
- A truncated JPEG isn't used and the note appears.
- A CMYK JPEG ends up as RGB in the output, which PIL reports as mode RGB.
- A WebP cover is used and embedded as JPEG.
- A valid RGB JPEG under 2400 px is embedded byte-identical, as it is now.

Add tests. Change nothing else.
