# Small faults left in the wordings panel

Status: open. Found by the independent review of pull request #179. None of them loses a writer's text.

## Signs in a wording

- **`&amp;` becomes `&`.** A code for a character goes in as the character that it stands for.
- **Two backslashes before a sign become one.** `\\server\share` loses one backslash, and `C:\*temp` loses the one before the `*`.
- **A web address is not used as a wording for the words of a link or for struck text.** Recto refuses it. In plain text, `www.example.com` becomes a written link.

## Passages

- **A passage over two kinds of block in Raw and Vim.** A passage from the middle of a heading to the middle of a paragraph puts the rest of the paragraph in the heading.
- **The first word of a draft that starts with a byte order mark** takes no wording. Recto refuses it.
- **A line that starts with an HTML comment** takes no wording when the comment is in the passage. Markdown hides that whole line.
- **A sentence ends at `!` directly before an image or a link.** The sentence scope then stops inside the image, and Recto refuses its wordings. The paragraph scope works.
- **A caret before the first letter of a sentence** opens the sentence before it.

## The wording on show

- **A table in Raw and Vim that is not in its tidy form.** The preview makes the table tidy, and the place of the passage moves. Text typed at that moment stays, but the wording is not kept.
- **A bold wording in italics that were written with `*`, in Rich.** Text typed while the wording is being kept makes the passage lose its wordings. The text is correct.
- **Another draft in the same panel.** If the draft changes while a wording is on show, the panel still reads the wordings of the first draft.

## Speed

- **One paragraph or one footnote of more than 250 KB.** A choice takes 4 to 9 seconds, and about 1 second before #179. Long lists and long quotes take less than 0.1 seconds.
