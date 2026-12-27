# A waiting image or flag can land in the wrong text, or be refused

Status: open. Found by the reviews of pull requests #190 and #192, and by the tests for #192. An image that is uploading and an open flag note each hold a place in the text (`lib/editor/held-places.ts`).

## Rich keeps a place when the whole text is replaced

1. Open `Second line.` in Rich, put the caret at the end, and paste an image.
2. While it uploads, restore a version from the history with the text `Completely different text.`
3. The image lands at the end of the new text. Raw and Vim refuse it with a message.

`seed` in `lib/editor/codemirror/editor.tsx` releases all places, but `seed` in `lib/editor/milkdown/index.tsx` does not. Do not release them there for every call: `takeChanges` calls `seed` first, and its places must stay. The fix must release them only for a seed that comes from outside `takeChanges`.

## Raw and Vim put a place at the start of a paragraph above a new paragraph

1. Open `Alpha beta gamma.` in Raw or Vim, put the caret at the start, and paste an image.
2. While it uploads, another window adds the paragraph `Top.` above.
3. The image lands before `Top.`, not before `Alpha`. An open flag note does the same.

The place stays with the words before it (`side` -1), and the new text goes in at the same offset. Rich is right here, because each paragraph is a node of its own.

## Rich refuses a place on an empty last line

1. Open `Hello.` in Rich, press Enter at the end, and paste an image on the empty line.
2. While it uploads, another window changes `Hello.`
3. The image is refused with a message, although the empty line is still there. A flag note stays in its field.

`takeChanges` first shows the clean text, which has no empty last line, and then puts the line back. Do not skip that first step: #192 tried it, and places and carets went to other paragraphs.
