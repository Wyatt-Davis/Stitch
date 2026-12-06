# FIX-04: Skip hidden, system, and playlist files everywhere, not only inside folders

**Bug:**
- Adding loose files with the picker, or dropping them outside a folder, shows red rows for `.DS_Store`, `._Chapter 1.mp3` (macOS AppleDouble files, which show up on USB sticks and network shares), `Thumbs.db` and `desktop.ini`.
- In Chrome, a `playlist.m3u` inside a dropped folder shows "This isn't an MP3. Remove it." because Chrome types it `audio/x-mpegurl` and the filter keeps anything typed `audio/*`.

**Cause:** the junk filter returns "keep" immediately when the path has no `/` (loose files), and inside folders it trusts any `audio/*` MIME type.

**Change:**
- Apply these rules to every incoming file, loose or in a folder: silently skip names starting with `.` (this covers `._*` and `.DS_Store`), any path segment starting with `.` or named `__MACOSX`, and `Thumbs.db`, `desktop.ini`, `Icon\r` and `.localized`.
- Always skip playlist and sidecar extensions, whatever their MIME type: `m3u`, `m3u8`, `pls`, `xspf`, `wpl`, `asx`, `cue`, `nfo`, `sfv`, `md5`, `log`, `txt`, `pdf`, `url`.
- Decide by file extension first, and use the MIME type only when the extension is missing or unknown.
- Keep the current behaviour of showing an error for a genuinely bad `.mp3`, and for a non-MP3 audio file such as `.m4a` that the user added on purpose.

**Tests:**
- Loose `.DS_Store`, `._01.mp3`, `Thumbs.db` and `desktop.ini` next to two MP3s give 2 chapters and no error rows.
- A folder with `playlist.m3u` (`audio/x-mpegurl`), `list.pls` and `book.cue` gives no error rows.
- A loose `notes.m4a` still shows "This isn't an MP3".

Add tests. Change nothing else.
