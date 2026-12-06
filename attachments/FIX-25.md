# FIX-25: Spacing fixes

1. Inside the card, the Narrator field (last details field) has no space below it before the next element / card edge. Add the same vertical gap below it that the other fields have between them (match existing spacing tokens).
2. The card touches the bottom of the page when content is tall. Add bottom padding to the page below the card, at least 48px on desktop and 24px on phones, so the card never sits flush with the viewport bottom when scrolled to the end.

Check at 1440, 1280, 768 and 375 widths. Change nothing else.
