# Small faults left in the writing check and Metaphors

Status: open. Found by the independent checks of pull request #118. None of them loses a writer's text.

## Settings

- **Two offline tabs of one account** can lose a setting. See [settings-from-two-offline-tabs.md](settings-from-two-offline-tabs.md).
- **Full browser storage.** `storeAccount` in `lib/studio/use-settings-sync.ts` records that it wrote the settings even when the browser refused. When there is space again, it writes at the next synced change, not before.

## Suggested rewrites

- **A draft that is not saved as it shows** gets a button and a message, not suggestions, until the writer edits it once. This happens in Raw and Vim for a draft in another form, and in every mode for a reopened draft whose last words are only autosaved. See [assist-reads-drafts-it-did-not-save.md](assist-reads-drafts-it-did-not-save.md).
- **Any change to the draft removes the suggestions**, also a change in another paragraph or window. The writer asks again.
- **A rewrite that swaps `_` for `*`**, or that repeats a very short sentence beside it, is not shown.

## Metaphors

- **Undo after `Keep it`.** The writer flags "pillar", changes the word to "column", goes back and selects `Keep it`. Undo brings the flag back. `Keep it` does not remove it a second time, because the note no longer has the same words.
- **Short links in Rich mode.** Rich mode writes `[a link][]` as `[a link](address)` when its paragraph changes. A flag is such a change. It is the same for any other edit.
- **The same words twice in one paragraph.** If only the second one has a flag, a later run gives that flag to the first one. The note and the paragraph are the same. It also happens for two phrases with the same letters, such as "pillar stone" and "pillar's tone".
- **Identical long paragraphs.** When four paragraphs in a row are the same and longer than 60 letters, the highlight for the third one is drawn in the second. It happens in Rich mode, and in Raw and Vim when the draft on the screen is not in its tidy form. The flag goes to the correct paragraph.
- **A letter written as an entity.** A phrase with `&eacute;` in the Markdown source has no highlight in Rich mode, or in Raw and Vim before the draft is tidied. The flag works.
- **A `---` block at the start that is not YAML, in Rich mode.** If the draft also has two identical paragraphs, the flag can go to the wrong one of them.
- **A phrase across a footnote mark.** The note of the flag keeps the `[^1]`.
- **A paragraph that ends in one backslash in Raw and Vim.** `Flag to rework` shows a message and writes nothing, because the backslash would break the flag.
- **`Flag to rework` in Rich mode on a very long draft.** It takes about 0.9 seconds at 50,000 words. About 0.6 seconds of this is Rich mode writing the draft as Markdown, before and after the flag.

## Metaphors: findings lost or stretched after an edit

A finding follows the edits that the writer makes after a run. When the place is not clear, the finding is removed. A new run finds it again.

- **A new, removed or split paragraph next to a changed one.** If one step does both, the findings in the changed paragraphs are removed. One edit in one place, such as a new paragraph, keeps them.
- **A moved paragraph** loses its findings. The other paragraphs keep theirs.
- **More than 200 changed paragraphs in one step** remove every finding.
- **A longer word that starts with the same word.** If "a pillar" becomes "a pillar-free column" and something else changes in the same step, the finding stays on "pillar".
- **A replaced word.** If only "pillar" becomes "column", the finding stays, now on "column".
- **A pasted paragraph that starts with the same words as the next one** can stretch the finding at the start of that next one over both.
- **A removed table row.** If the first row "pillar of ice" is removed and the next row starts with "pillar", the finding can move to that row, and the finding of that row is lost.
- **A moved space or apostrophe.** If one edit keeps every letter in order but moves a word break across the finding, the finding covers parts of two words. "tall" in "a tall stranger" becomes "t all" in "at all stranger".
- **One finding across two paragraphs** can be lost when the second one is written again. `Back` then does not reach it. Two findings in one stop, one in each paragraph, work.
- **Rare Markdown before or in the phrase.** The finding can lose a letter, be lost, or move to the same word earlier in the paragraph. The cases are `&gt;`, `&#32;` or `\>` at the start of a continued line, codes for two characters such as `&fjlig;`, codes such as `&amp;amp;`, a double backslash, an escaped first character, inline code that contains a backtick or starts with two spaces, and code blocks. In the draft itself nothing is wrong.

## Corrections

- **Edits that no rule makes today.** `safeReplacements` accepts a letters-only change inside code or front matter, and a change of `ww.` to `www.`. Harper and the style rules do not offer these.
- **A correction that is safe but not offered.** This happens for a link definition on two lines in a blockquote, two definitions that differ only by a no-break space, and an escaped line break in a link name.
- **One very large blockquote or table is slow.** 160 corrections in a blockquote of 80 paragraphs take about 2.3 seconds, because the whole blockquote is read again for each one.
- **Two insertions at the same place** are both made by `Fix all` in Raw and Vim.
- **Old checks wait in the worker queue** and run before the newest one.
