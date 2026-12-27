# An open flag note is lost when the document changes without a blur

Status: open. Found by the review of pull request #192. It was there before #190.

1. Open a document with `Doc one<!--flag: A-->.` in Rich, Raw or Vim, and click the flag.
2. Type `precious note` in the field. Do not leave the field.
3. Press `⌘N`. The shortcut also works while the focus is in the field.
4. The field closes with no message. Document 1 still has the note `A`. The words are gone.

A new flag from `⌘⇧X` loses its words in the same way. A click in the sidebar is safe, because the field loses the focus first and saves.

The effect on `activeDocId` in `lib/studio/use-flags.ts` closes the draft and does not save it. At that time `getHandle` already gives the editor of the next document. The fix is to keep the editor that the draft was opened in, and to save the words there before the draft closes. When the save fails, the words must stay on the screen with a message.

Close this when a test in `lib/studio/open-flag-note.test.tsx` changes `activeDocId` while a field has words, and document 1 gets the note in all three modes.
