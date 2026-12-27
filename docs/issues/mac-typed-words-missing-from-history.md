# Words typed just before another change can be missing from History

Status: open. Mac only. The Restore case is fixed.

A typed word waits in memory for a pause of 500 ms, then becomes a step in History. The draft on disk holds only the newest text. If a newer text replaces the draft first, the word exists only in memory. A session that then rebuilds itself from the disk loses the word. It is in no history step, no draft and no queued change, and no message tells the writer.

## Restore: fixed

1. Type a word and stop.
2. Restore an older version at the moment that the pause ends.

The pause save found a newer draft than it expected, failed, and rebuilt the session from the restored text. It now writes the word as its own step and keeps the newer draft, as an ordinary edit already does. `pauseCommitBeforeReplacement` in `OrderedIngressTests.swift` covers it.

## Undo, a click in History, and a new wording: open

1. Type a word.
2. Before the pause ends, press ⌘Z, click a step in History or add a wording.
3. Before that command starts, remove the word again.

The writer removed the word, but no step in History has it. #197 holds keys until Undo lands, and in a test the word was then kept for Undo. A click in History and a new wording still lose it there. `catchUpWithStore` in `DocumentSession.swift` rebuilds the session from the newer draft before the command runs.

A fix must first write the text in memory as a step and keep the newer draft for the edit that waits. A move must still stop when newer text arrives. Close this when the word can be read in History after each of the three commands.
