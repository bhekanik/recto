# On the Mac, a click on a suggestion in History shows a sync failure

Status: open. No text is lost.

In Recto for Mac, a click on a suggestion in History still shows it as the draft. The server refuses that move (ADR-54), so the document shows a sync failure. The next edit syncs and clears the failure, but that edit then holds the text of the suggestion.

To fix it, the Mac must show the text of the suggestion and offer the review, as the web does.

Close this when a click on a suggestion in the Mac's History does not move the draft.
