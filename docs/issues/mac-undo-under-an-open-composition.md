# Finishing a letter keeps the result of Undo on the Mac

Fixed on this branch. The bug affects Recto for Mac 0.1.14.

1. Open a document with `Alpha.`, then add ` Undone1` as its own step.
2. Press ⌘Z and start an accent at the end of the text at once.
3. Wait until Undo finishes, then finish the letter `é`.

Rich, Raw and Vim now show `Alpha.é` with the caret after the letter. Before the fix, all three showed `Alpha. Undone1é`.

Recto places the finished letter by position across Undo and Redo. If you type inside words the move removes, Recto keeps your text and tells you why. Cancelling the letter leaves the move in place.

Incoming web edits still merge by word. If the web removes ` Undone1` while you finish `é` at its end, Recto keeps `Alpha. Undone1é`.

[UndoTypingTests](../../apple/RectoApp/Tests/UndoTypingTests.swift) covers the history steps and caret. [CompositionTests](../../apple/Packages/RectoEditor/Tests/RectoEditorTests/CompositionTests.swift) checks the web merge.
