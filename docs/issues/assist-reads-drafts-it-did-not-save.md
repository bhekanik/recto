# Assist asks for one edit before it works on some drafts

Status: open. No text is lost. The first fault below is old. The second is the price of a repair: before it, Assist could store another window's words as a version of this window (the Quality review calls that R2-Z13).

## A draft that is not in normal form

Raw and Vim show `_italic_` where the saved draft can still have `*italic*`. The server compares the text on screen with the saved text, so `Shorten`, the reviews and `Suggest wordings` do not start. A message says to edit the draft once. A click on a marked word does the same.

## Words that this window did not type

Another window or device can save words before it makes a version of them. They show in this window as held text. The same is true for a draft that was opened again when its last words were only autosaved.

- `Shorten` and the reviews in Assist read this text and store nothing.
- `Suggest wordings`, `Rewrite`, the AI draft review and "compare" on a finding store their answer as a version. That version would hold the other window's words. If the writer then deletes them in the other window, they can come back. So these four do not start, and a message says to make one edit first.
- An edit by the writer stores this text as its own step, as typing does: keeping a wording that is previewed, removing a wording, flagging or keeping a metaphor, and making the cuts. To start a pass or to look at a wording is not an edit and stores nothing.

## Two small faults on words that another device then deletes

- `Add this draft` stores these words for search under the current version, so `Find related passages` can still find them after they are deleted, until the draft gets a new version (`handleReindex`, and `allStaleDocuments` in `convex/embeddings.ts`).
- A Lab request that lost its connection on these words blocks new Lab requests on the same version for about 30 minutes, also after the words are deleted; one edit ends the block (`latestRecoverable` and the claim check in `convex/ai/runs.ts`).

## What the first repair showed

- Do not record the tidy form of the draft before a request. When another window had just saved an edit, that step won and the edit was lost.
- Sending the saved text and moving the answers to the text on screen is not simple. A range that starts or ends at a mark lost the mark: a cut on `*very* ` became `very_ `. After a `Title` heading underlined with `=`, a wording was stored at a place that is only correct in the tidy form, so it came loose at once.
- A wait for the other window can be endless. For a reopened draft, no other window will ever save those words.

Close this when Assist works on a draft that is not in normal form, and when the four that store an answer work on a reopened autosaved draft, and tests with two windows show that Assist still never stores words from another window.
