# FIX-31: Clear Audible-sourced data when the lookup no longer applies

Bug: after a book with an Audible match (cover + narrator auto-filled from Audible), changing the title/author to a book that isn't found leaves the old Audible cover and narrator "David Horovitch" in place, while the line says "Failed to find chapter names on Audible."

Fix: track which fields were filled from Audible (cover, narrator, chapter names). Whenever the active Audible match is dropped or replaced (lookup fails after title/author change, a new link is used, Start over, files change so the match no longer applies), clear or replace ONLY those Audible-sourced values. Never clear values the user typed or provided (their own cover file, embedded art, a narrator they typed or from tags). This must also hold after Start over → Undo restores state (restore the sourcing flags too).

Tests: match → change title to unknown → cover and narrator from Audible are cleared, chapter names revert to Chapter N; user-typed narrator survives; user cover survives; Undo restore then failed lookup also clears.

Add tests. Change nothing else.
