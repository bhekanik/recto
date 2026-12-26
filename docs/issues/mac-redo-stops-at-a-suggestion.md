# On the Mac, redo cannot reach an edit that was written on a suggestion

Status: open. No text is lost.

An older version of Recto could leave the draft on a suggestion, and the owner could write on from there. In Recto for Mac, undo of that edit goes past the suggestion, but redo is then off. The edit is still in History, and the web can redo it (ADR-54).

To fix it, `redoTarget` in `DocumentSession.swift` must go past suggestions to the newest edit of the owner's own that follows them, as `redoTarget` in `lib/history/use-document-history.ts` does.

Close this when redo on the Mac returns to such an edit.
