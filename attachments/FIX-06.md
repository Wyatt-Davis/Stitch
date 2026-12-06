# FIX-06: The single-file "Download HTML" copy must work on its own

**Bug:** when the downloaded `stitch.html` is opened from disk (`file://`):
- Menu → "Open-source licenses" opens `licenses.html`, which doesn't exist next to the file, so the browser shows an error page. The file ships GPL ffmpeg and LGPL mpg123 code with no license text.
- Menu → "Download HTML" doesn't download anything. It navigates the tab to `./stitch.html`, which is a different copy or an error page if the user's file is named `stitch (1).html`, and any work in the tab is lost.

**Change:**
- In the single-file build, embed the licenses page content: the same per-component cards, license names and full license texts as `licenses.html`. Show it as an in-app dialog, the same style as Privacy, opened from the licenses menu item. Use the in-app dialog on the hosted site too, so both builds behave the same. Keep `licenses.html` and `licenses.txt` on the site.
- In the single-file build (detect with `location.protocol === 'file:'` or a build flag), hide the "Download HTML" menu item, since the user already has the file.
- Don't change the hosted site's Download HTML behaviour.

**Tests:**
- The single-file build opened from `file://` with network blocked shows the licenses dialog with the ffmpeg (GPL) and mpg123 (LGPL) texts, and Download HTML isn't present.
- The hosted build still offers Download HTML.

Add tests. Change nothing else.
