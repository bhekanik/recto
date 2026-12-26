# Assist refuses some drafts in Raw and Vim, and can store another window's words

Status: open. Both faults are live, and both are in `source()` in `lib/writing/use-lab.ts`. A repair was written for pull request #162 and taken out again, because it brought new faults.

## Assist refuses a draft that is not in normal form

Raw and Vim show `_italic_` where the saved draft can still have `*italic*`. `source()` sends the text on screen with the id of the saved history step. The server compares the two and answers that the document changed. So `Shorten`, the reviews and `Suggest wordings` fail every time, until the writer edits the draft once in that mode. A click on a marked word has the same limit, but its message says to edit the draft.

## Starting Assist can store another window's unsaved words

Two windows have the same draft open. The other window is still typing, and its autosaved words show in this one. `source()` calls `flush()`, which records those words as a history step of this window. If the writer then deletes them in the other window, they can come back. The Quality review calls this R2-Z13.

## What the first repair showed

- Do not record the tidy form of the draft before a request. When another window had just saved an edit, that step won and the edit was lost.
- Sending the saved text and moving the answers to the text on screen is not simple. A range that starts or ends at a mark lost the mark: a cut on `*very* ` became `very_ `. After a `Title` heading underlined with `=`, a wording was stored at a place that is only correct in the tidy form, so it came loose at once.
- `flush({ typedOnly: true })` leaves the words of another window alone. But a window that reopened an autosaved draft also holds words that it did not type, and no other window will ever save them. A wait for them never ends.
- `savedAs()` in `lib/writing/use-lab.ts` is the safe part: it sends only when the saved text and the text on screen are the same string.

Close this when tests with two real windows show that Assist works on a draft that is not in normal form, and on a reopened autosaved draft, and that it never stores words from another window.
