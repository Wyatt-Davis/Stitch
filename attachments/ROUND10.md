# Stitch round 10: match the library mockup

The live library background is a flat repeating tile and too busy; it doesn't match MOCKUP-library.png. Fix it by using the attached rendered background image. Visual only, keep behavior and tests.

1. Background image: add library-bg.webp (2880x1800) and library-bg-1440.webp to public/ (or src/assets). Replace the generated CSS/SVG shelf pattern with this image: background-size cover, background-position left top (keep the lamp visible at top-left), position fixed full viewport, aria-hidden, pointer-events none. Use image-set / a media query so screens <=1440px wide load the 1440 version. Remove the old tiled shelves.
2. Readability layer over the image (Dark): a radial dark vignette centred on the card (rgba(6,20,18,0.55) in the middle fading to 0.15 at the edges), so the card and title pop and the shelves read as ambience.
3. Subtitle: move "Convert MP3 chapters to an M4B audiobook." inside the card as its first line (like the mockup), cream, 15px, centered. Give the title ~20px space below it so nothing overlaps.
4. Footer "Files never leave your device." must be legible: put it in a small pill (rgba(8,22,20,0.7) background, 999px radius, 6px 14px padding, cream #E9DFC9 text).
5. Light theme: same image with a daytime treatment: CSS filter sepia(0.25) saturate(0.6) brightness(1.35) on the image, plus a cream overlay rgba(244,235,221,0.72). No lamp glow emphasis. Card stays cream with brass frame and cocoa text; footer pill uses rgba(251,246,238,0.85) with cocoa text.
6. Upload icon: use a file-with-up-arrow icon (inline SVG) instead of the plain document.

Run tests, then publish to the same stitch-m4b.grok.me site.
