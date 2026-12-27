# Check spelling, grammar and style

The writing check works on the web when you write in rich text, Markdown or Vim. It is off until you turn it on.

- Press `⌘;` (`Ctrl+;` on Windows and Linux) to turn spelling and grammar on or off.
- Press `⇧⌘;` (`Ctrl+Shift+;`) to open the Writing check tab in the side panel. Choose `Check this draft` to turn on both checks, or turn on `Style` alone.

When you turn on a check, the Writing check tab opens in the side panel with every issue: mistakes first, then style.

The first check downloads about 8 MB. After that, the browser keeps it. The checks run on your device. You can use them with Assist off. Sync still saves library drafts to your account.

## Fix an issue

Point at a marked word or sentence. A card explains the problem and shows the possible corrections. Choose one to replace the word. Undo brings the old word back. `Edit it` selects the words when there is no short correction. On a touch screen, tap an underlined word, or use the list in the panel.

To work through the draft, choose `Fix them one by one` in the panel. The arrows in the card go to the next and the previous issue.

The panel shows a repeated mistake once, with the number of copies. `Change all` corrects every copy. For a repeated style note, `Show them` goes to each place, because the best change depends on the sentence.

To work from the keyboard, press `⌥⌘;` (`Ctrl+Alt+;`). Recto goes to the next issue and opens its card. Press Return to accept the first correction and move to the next issue. Press Escape to return to the draft.

A card has these other choices. `Undo` appears for a few seconds after you dismiss an issue or turn off a check.

- A style card says why the word is marked and shows a short example. If the reason does not fit your sentence, choose `Dismiss`.
- `Dismiss` hides this issue in this document, on this device.
- `Add to dictionary` accepts the word in all your documents.
- `Turn off this check` stops one grammar or style rule in all your documents.

## Rewrite a sentence with Assist

1. Open the Assist tab and choose `Turn on Assist`. Read the notice and choose `Accept and turn on` to continue. If Recto asks for your OpenRouter key, enter it and choose `Save key`.
2. Click a marked style issue or a mistake with no short correction. If you opened the card by hovering or using the arrows, choose `Suggest a rewrite`. A new request sends the draft, sentence and issue to OpenRouter and the model provider. LangSmith also receives the request and reply. If you use your own key, OpenRouter can charge your account.
3. Compare up to three versions. Recto shows the changed words in bold. Choose one to replace that sentence. Undo restores it.

If Markdown or Vim shows `_first_` where the saved version uses `*first*`, you can ask straight away. You do not need to edit the formatting.

If the card offers the button instead, let the draft finish saving and choose `Suggest a rewrite`. A [reopened autosave or text from another window](../issues/assist-reads-drafts-it-did-not-save.md) can still differ from the last version. If Recto asks for an edit, check that these are the words you want to keep before you edit and try again.

An edit in either window clears the suggestions from the open card. Click the mark again. If the sentence and issue still match, Recto reuses the answer without a new request. If the sentence occurs twice, click the copy you want to change. Switching documents, reloading the page or turning off Assist clears the saved answers.

To compare several wordings over time, [keep alternatives with the draft](compare-wordings-with-alternatives.md).

## Read the marks

| Mark | Meaning |
|---|---|
| Wavy red underline | Spelling |
| Wavy accent underline | Grammar, punctuation or a capital letter |
| Straight underline | Passive voice, an adverb, or a wordy or vague phrase |
| Yellow background | A sentence that is hard to read |
| Darker yellow background | A sentence that is very hard to read |

The status bar shows how many issues there are, or says that the check failed. Click it to open the panel.

The panel also shows the reading grade, how many sentences are hard to read, and the number of paragraphs and characters. The grade is the Automated Readability Index: the number of years of school a reader needs. Lower is easier.

## Change what it checks

Open the panel and choose `Check settings`.

- `English` sets American, British, Australian, Canadian or Indian spelling. The default follows your browser.
- `Written for` sets how hard a sentence can be before Recto marks it.
- The style switches turn off passive voice, hard sentences, adverbs, or wordy and vague phrases.
- Your dictionary and the checks you turned off are listed here. You can remove a word, or turn a check back on.

To bring back the issues you dismissed, choose `Show again` under the issues.

## Know the limits

The check uses rules, so it misses some errors that depend on meaning. For a deeper read, choose `Proofread with Assist` in the panel. That sends the draft to the AI service. Assist must be on.

The check works for English only. If a draft is in another language, Recto uses the spelling check in your browser. Title and subtitle fields use the spelling check in your browser when spelling and grammar is on.
