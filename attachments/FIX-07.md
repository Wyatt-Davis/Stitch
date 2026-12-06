# FIX-07: Pick the output sample rate by duration, and break ties toward the higher rate

**Bug:** with chapters at 8, 11.025, 16, 22.05 and 48 kHz (one file each), the whole audiobook is encoded at 8 kHz, so the 48 kHz chapters come out at telephone quality. Any tie, for example 2 files at 22.05 kHz and 2 at 44.1 kHz, also picks the lower rate.

**Cause:** the audio plan counts files per sample rate and breaks ties with "lower wins".

**Change:**
- Weight each sample rate by its total decoded duration, not its file count. The rate with the most total duration wins.
- If two rates are within 5% of each other's total duration, pick the higher one.
- Still snap to the supported AAC rates as today, and never pick above the highest source rate.
- Channel and bitrate rules are unchanged.

**Tests:**
- One file each at 8/11.025/16/22.05/48 kHz gives 48 kHz.
- 2×22.05 kHz plus 2×44.1 kHz, all the same length, gives 44.1 kHz.
- 6×44.1 kHz plus 2×22.05 kHz gives 44.1 kHz (unchanged).
- A 10-hour 22.05 kHz file plus a 1-minute 44.1 kHz intro gives 22.05 kHz.

Add tests. Change nothing else.
