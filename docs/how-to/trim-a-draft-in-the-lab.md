# Trim and review a draft in the Lab

The Lab reads a library draft and proposes cuts. It only deletes; it never rewrites, adds or reorders your words. Assist must be on (`Turn on Assist` in the command palette). On the Mac, the draft must also be synced.

On the Mac, open the Lab with the flask button beside the formatting toolbar, or search for "shorten" in the command palette, and choose how hard to trim. The web app has the same cuts and reviews in the Assist tab of the side panel. Choose `Turn on Assist` there, then pick 10%, 20%, 30% or 50% under `Shorten`. You can also type "shorten" in the command palette. Preview does not show the cuts, so write in rich text, Markdown or Vim.

The Mac app and the command palette name the four cuts `Shorten by a tenth`, `Shorten by a fifth`, `Shorten by a third` and `Shorten by half`.

The percentage is a request, not a quota. The Lab cuts what contributes least (repetition, throat-clearing, hedges and filler) and stops early rather than cut meaning, facts, quotations or your voice.

While it reads the draft, the bar under the draft says so. When it finishes, the words it would cut fade in place and the bar shows the word count before and after. Click a faded word to keep it; click it again to cut it after all. `Walk through` steps through the cuts one at a time with the Lab's reason for each, and `Keep the words` or `Cut them` decides each one. `Make the cuts` deletes what is still faded as one step, so a single Undo brings it all back. `Done` sets the proposal aside without changing anything.

The proposal belongs to the text it was made for. If you type while it is showing, it goes away; run the Lab again for the new text. A suggestion the Lab could not match to exactly one place in the draft is left out and counted in the bar, so a cut never lands on the wrong words.

## Review a draft on the Mac or the web

On the Mac, open the flask menu. On the web, open `Review` in the Assist tab. You can also search for any of the six reviews in the command palette. Each review reads the whole draft. Only you can change the text.

- Review the opening: an assessment of how your first paragraph sets up the piece, and up to three alternative openings built only from what the draft already says. `Compare openings` adds them as alternatives for that paragraph, so you step through them in place with the arrow keys and keep the one you want.
- Find confusing passages: places a reader would stumble, each with the concrete difficulty.
- Check voice and phrasing: wording that does not sound like the rest of your draft.
- Proofread: up to 25 definite errors that depend on the meaning of the sentence, which the [writing check](./check-spelling-grammar-and-style.md) can miss.
- Check the tone: how the draft sounds to a reader, and passages that work against it.
- Find the metaphors: every metaphor in the draft, so that you can judge each one. It works differently from the other passes: see [below](#judge-the-metaphors).

For the first five reviews, each point quotes the exact passage, which is underlined in the draft. `Show` takes you there. Where there is a restrained rewrite, `Compare wording` adds it to that passage's alternatives and opens the alternatives panel, so you read it in its sentence before deciding. `Dismiss` drops the point. When a fix needs something only you know, the point asks you for it instead of inventing it. Points move with the text as you edit; one an edit cuts across is dropped.

## Judge the metaphors

Metaphors are easy to read past, and two that are fine alone can clash when they are together. `Find the metaphors` makes you stop at them. You decide which ones work.

1. Choose `Find the metaphors` in the flask menu on the Mac or the Assist tab on the web. Recto highlights each metaphor in the draft. It also highlights words whose feeling does not fit the sentence, such as an attack that is "nestled" in a year of war. On wide screens on both the Mac and the web, each metaphor appears as a note in the right margin beside its line.
2. Choose `Walk through`, or select any note in the margin or highlighted metaphor in the draft. The rest of the draft fades. The margin card (or a centred floating card on narrow screens) quotes the metaphors that you read together and says what would happen if they were literally true. Then it asks if the picture does the job there.
3. Choose `Keep it`, or choose `Flag to rework` to leave a writing flag at the end of that paragraph. The flag names the words. Open Notes to see the flags. You can edit the sentence in the draft during the review.
4. Use the previous and next controls (or the Left and Right arrow keys while the card has focus) to revisit a decision. If you choose `Keep it`, Recto removes the flag for that group. After the last decision, choose `Walk through again` to revisit all the groups.

`Show Assist’s view` gives the feeling of the sentence and any word that does not share it, says if the literal picture could happen, and then gives an opinion. An impossible picture can still be a good metaphor: "time flies" is one. The view stays hidden until you ask, so that you judge first.

The marks of the writing check are hidden until you choose `Done`.

An everyday metaphor, such as "grasp an idea", gets a faint underline and no stop. So does a phrase that Assist noticed only once and has no doubt about. When two or more are close together, they do get a stop. `Done` removes the highlights and leaves your flags. Assist can miss some metaphors, and its opinion can change if you run it again. If the literal picture could not happen but Assist found no fault, the view tells you to look closely.

[Return to the macOS app guide](../../apple/RectoApp/README.md).
