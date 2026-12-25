# Trim and review a draft in the Lab

The Lab reads a library draft and proposes cuts. It only deletes; it never rewrites, adds or reorders your words. On the Mac, AI must be on (`Toggle AI` in the command palette), and the draft must be synced.

On the Mac, open the Lab with the flask button beside the formatting toolbar, or search for "Lab" in the command palette, and choose how hard to trim. The web app has the same cuts and reviews in the Assist tab of the side panel. Choose `Turn on Assist` there, then pick 10%, 20%, 30% or 50% under `Shorten`. You can also type "shorten" in the command palette. Preview does not show the cuts, so write in rich text, Markdown or Vim.

The Mac app names the four cuts:

- Slight trim: about 10% shorter
- Tighten more: about 20% shorter
- Even sharper: about 30% shorter
- Cut in half: about 50% shorter

The percentage is a request, not a quota. The Lab cuts what contributes least (repetition, throat-clearing, hedges and filler) and stops early rather than cut meaning, facts, quotations or your voice.

While it reads the draft, the bar under the draft says so. When it finishes, the words it would cut fade in place and the bar shows the word count before and after. Click a faded word to keep it; click it again to cut it after all. `Walk through` steps through the cuts one at a time with the Lab's reason for each, and `Keep the words` or `Cut them` decides each one. `Make the cuts` deletes what is still faded as one step, so a single Undo brings it all back. `Done` sets the proposal aside without changing anything.

The proposal belongs to the text it was made for. If you type while it is showing, it goes away; run the Lab again for the new text. A suggestion the Lab could not match to exactly one place in the draft is left out and counted in the bar, so a cut never lands on the wrong words.

## Review the opening, clarity and voice

The same menu has three editorial passes. On the web they are under `Review` in the Assist tab, where the first is called `Review the opening`. Each reads the whole draft and opens a review beside it; none of them changes your text.

- Improve the opening: an assessment of how your first paragraph sets up the piece, and up to three alternative openings built only from what the draft already says. `Compare openings` adds them as alternatives for that paragraph, so you step through them in place with the arrow keys and keep the one you want.
- Find confusing passages: places a reader would stumble, each with the concrete difficulty.
- Check voice and phrasing: wording that does not sound like the rest of your draft.

Each point quotes the exact passage, which is underlined in the draft. `Show` takes you there. Where there is a restrained rewrite, `Compare wording` adds it to that passage's alternatives and opens the alternatives panel, so you read it in its sentence before deciding. `Dismiss` drops the point. When a fix needs something only you know, the point asks you for it instead of inventing it. Points move with the text as you edit; one an edit cuts across is dropped.

[Return to the macOS app guide](../../apple/RectoApp/README.md).
