# FIX-45: Book title taken from a "CD1", "MP3" or outer wrapper folder instead of the book folder

Reproduced on the live site (bundle `main-BC7oOlnx.js` / `app-CDG8Jw5W.js`, FIX-44) on 2026-11-24. Fix it, add the tests, and change nothing else.

## 1. Multi-disc and generic sub-folders give the wrong Title (P2)
Tag-less MP3s, chosen with "Choose folder" (same result when dropped):

| Folder chosen | Files | Title now | Expected |
|---|---|---|---|
| `w2_cds/` | `The Hobbit - J.R.R. Tolkien/CD1/01–03.mp3`, `…/CD2/01–02.mp3` | "w2_cds" (the folder the user chose to wrap it) | "The Hobbit", Author "J.R.R. Tolkien" |
| `w3_deep/` | `Audiobooks/Tolkien/The Hobbit/CD1/01–03.mp3` | "CD1" | "The Hobbit" (Author from tags or empty) |
| `w4_mp3/` | `The Hobbit - J.R.R. Tolkien/MP3/01–03.mp3` | "MP3" | "The Hobbit", Author "J.R.R. Tolkien" |

These still work and must keep working: `Downloads/The Hobbit - J.R.R. Tolkien/…` and `Audiobooks/The Hobbit - J.R.R. Tolkien/…` give "The Hobbit" / "J.R.R. Tolkien"; `The Hobbit/The Hobbit/…` gives "The Hobbit"; real tags beat any folder name; CD1 files still play before CD2 files.

- **Cause:** the folder-title function (`E()` in `app-CDG8Jw5W.js`, prettified line ~147) returns the shared immediate parent if every file has the same one, otherwise the top path segment. With `CD1`/`CD2` the parents differ, so it falls back to the outermost folder (the wrapper). With one `CD1` or `MP3` sub-folder, the generic name itself is used.
- **Fix:**
  1. Take the deepest folder path common to all audio files.
  2. Walk up from it, skipping generic names (case-insensitive, trimmed): `CD ?\d+`, `Dis[ck] ?\d+`, `Part ?\d+`, `Disc|Disk|CD|MP3|M4A|M4B|AAC|FLAC|Audio|Audiobook(s)?|Files|Tracks|Downloads|Desktop|Music|Books|Unabridged`, and names that are only digits.
  3. Use the first non-generic folder. If every folder is generic, use no folder title (Title stays empty with the "Untitled" placeholder).
  4. The existing "Title - Author" split then runs on that name as it does today.
- **Tests (unit, on the path list the picker or drop gives):**
  - `w2_cds/The Hobbit - J.R.R. Tolkien/CD1/01.mp3` + `…/CD2/01.mp3` → "The Hobbit" / "J.R.R. Tolkien".
  - `w3_deep/Audiobooks/Tolkien/The Hobbit/CD1/01.mp3` → "The Hobbit".
  - `w4_mp3/The Hobbit - J.R.R. Tolkien/MP3/01.mp3` → "The Hobbit" / "J.R.R. Tolkien".
  - `Downloads/The Hobbit - J.R.R. Tolkien/01.mp3` → "The Hobbit" / "J.R.R. Tolkien" (unchanged).
  - `CD1/01.mp3` alone → no folder title.
  - Tagged files keep their tag title.

## Acceptance
Each test above passes, and all existing tests pass.
