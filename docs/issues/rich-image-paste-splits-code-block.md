# An image pasted inside a code block splits it in Rich mode

Status: open, minor. No text is lost.

In Rich mode, put the caret inside a code block and paste or drop an image. After the upload, `insertUploadedImage` in `lib/editor/milkdown/index.tsx` inserts an `image` node at the caret. A code block holds only text, so ProseMirror splits it: the image lands between two code blocks.

Raw mode inserts `![alt](url)` as text at the caret and does not split anything.

Decide where the image goes: as its own paragraph after the code block, or as Markdown text inside it. Text pasted into a code block already stays text. Verify that the code block stays whole for a caret at its start, middle and end, for both paste and drop.
