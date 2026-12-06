# FIX-21: Default chapter names "Chapter N"

Everywhere the app falls back to "Part N" for a chapter name (no usable tag or file name), use "Chapter N" instead (Chapter 1, Chapter 2…). Update the tests that expect "Part N". Do not rename real names that contain "Part" (e.g. "Part I", "Part One" from tags or file names).

Add tests. Change nothing else.
