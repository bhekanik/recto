# Small faults left in the writing check and Metaphors

Status: open. Found by the independent checks of pull request #118. None of them loses a writer's text.

## Settings

- **Two offline tabs of one account.** Each tab writes all of its settings to `recto:account-settings:<user id>`. If one tab adds a dictionary word offline and the other changes the theme offline, the stored copy loses the word. It is lost for good only if the first tab closes before it is online again. The fix is to merge the unsent keys of the stored copy before each write.
- **Full browser storage.** `storeAccount` in `lib/studio/use-settings-sync.ts` records that it wrote the settings even when the browser refused. When there is space again, it writes at the next synced change, not before.

## Metaphors

- **Undo after `Keep it`.** The writer flags "pillar", changes the word to "column", goes back and selects `Keep it`. Undo brings the flag back. `Keep it` does not remove it a second time, because the note no longer has the same words.
- **Short links in Rich mode.** Rich mode writes `[a link][]` as `[a link](address)` when its paragraph changes. A flag is such a change. It is the same for any other edit.
- **The same words twice in one paragraph.** If only the second one has a flag, a later run gives that flag to the first one. The note and the paragraph are the same.
- **Identical long paragraphs in Rich mode.** When four paragraphs in a row are the same and longer than 60 letters, the highlight for the third one is drawn in the second. The flag goes to the correct paragraph.
- **A letter written as an entity in Rich mode.** A phrase with `&eacute;` in the Markdown source has no highlight in Rich mode. The flag works.
- **A paragraph that ends in one backslash in Raw and Vim.** `Flag to rework` shows a message and writes nothing, because the backslash would break the flag.
- **`Flag to rework` in Rich mode on a very long draft.** It takes about 0.9 seconds at 50,000 words. About 0.6 seconds of this is Rich mode writing the draft as Markdown, before and after the flag.

## Corrections

- **Edits that no rule makes today.** `safeReplacements` accepts a letters-only change inside code or front matter, and a change of `ww.` to `www.`. Harper and the style rules do not offer these.
- **A correction that is safe but not offered.** This happens for a link definition on two lines in a blockquote, two definitions that differ only by a no-break space, and an escaped line break in a link name.
- **One very large blockquote or table is slow.** 160 corrections in a blockquote of 80 paragraphs take about 2.3 seconds, because the whole blockquote is read again for each one.
- **Rich mode offers a correction that deletes a linked word**, then refuses it with a message.
- **Two insertions at the same place** are both made by `Fix all` in Raw and Vim.
- **Old checks wait in the worker queue** and run before the newest one.
