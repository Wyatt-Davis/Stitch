# FIX-02: The fast path (WebCodecs) must not fail when the encoder returns slightly fewer samples, and must fall back to ffmpeg

**Bug:** on the WebKit (Safari) engine with WebCodecs AAC, every book fails at the very end with "Couldn't make the audiobook. Try again."

The worker error is `INTERNAL: totalSamples must be 1..4407744, got 4410000`, thrown from the muxer's `finalize()` via `buildBook`. On a 100 s book the encoder delivered 2,256 fewer samples (about 51 ms) than planned.

**Change:**
1. **Muxer `finalize()`:** if the requested `totalSamples` is greater than `mediaSamples - encoderDelay`, clamp it to that value instead of throwing. Only throw if the result is ≤ 0. Keep the chapter starts, and clamp the last chapter's end to the new total.
2. **Encoder flush:** on the WebCodecs path, after the last chapter, call `flush()` and wait for it so the final partial frame is emitted. If the encoder still comes up short, pad the last frame with silence so the total matches the decoded input (gaps under 1 frame plus the encoder delay are fine).
3. **Automatic fallback:** if the WebCodecs path throws anything other than CANCELLED or NO_SPACE, discard its temp output and rerun the same book once with the ffmpeg fallback encoder. While that runs, show the existing "This may take a while" note. Show the error only if the fallback fails too.

**Tests:**
- A mock encoder that returns N−2256 samples finishes without error. The output duration is within 60 ms of the input, and the chapter starts are unchanged.
- A mock fast path that throws INTERNAL triggers exactly one fallback run, which succeeds.
- CANCELLED never triggers the fallback.

Add tests. Change nothing else.
