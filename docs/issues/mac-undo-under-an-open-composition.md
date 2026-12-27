# Undo is lost when an input method is still open as it lands

Status: open. Mac only. No letter is lost.

An input method, such as Japanese input or an accent key, keeps a letter open until the writer confirms it. If the letter is still open when Undo lands, and it touches the words that Undo removes, the words come back. No message tells the writer.

1. Open a document with `Alpha.`, then add ` Undone1` as its own step.
2. Press ⌘Z and start an accent at the end of the text at once.
3. Wait until Undo lands, then finish the letter `é`.

The text is `Alpha. Undone1é`. The expected text is `Alpha.é`. Rich, Raw and Vim do the same.

A letter that is finished before Undo lands is correct. A letter that does not touch the undone words is also correct.

The model puts held keys back by their place. An open letter does not go through the model. The editor holds it, and `releaseComposition` in `RectoTextStorage.swift` puts it back with the word merge that also serves text from the web. That merge treats a letter which touches a removed word as a change to the word.

There are two ways to fix it. Give the editor the place rule for Undo and Redo, or show the message that a key typed inside the undone words gets. The word merge must stay as it is for text from the web.

`inTheEditor` in `UndoTypingTests.swift` records this as a known issue.
