# FIX-15: Show the right length for VBR MP3s without a Xing/VBRI header

**Bug:** a 6.0 s VBR MP3 encoded without a Xing header shows 0:01 in the chapter list, and the book total is short (37 s instead of 42 s). The output is correct, but the list, the total, and the progress and ETA estimates use the bad estimate.

**Cause:** with no Xing/VBRI header, the duration is estimated from the first frame's bitrate and the file size.

**Change:**
- With no Xing/VBRI header, check whether the frame bitrates vary across 3 sample points (start, middle, end, about 20 frames each). If they do, scan all frame headers to count frames (header parsing only, no decoding; this is fast even for 100 MB).
- Use the CBR shortcut only when every sample point has the same bitrate.

**Tests:**
- A 6.0 s VBR file without Xing (`ffmpeg … -q:a 5 -write_xing 0`) is estimated within 0.2 s.
- CBR estimates are unchanged.
- Inspecting a 100 MB CBR file isn't measurably slower.

Add tests. Change nothing else.
