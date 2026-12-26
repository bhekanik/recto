# The Word file leaves out the title and shows code as ordinary text

Status: open. Found in the design review of release 22; both faults are older than that release.

1. The title and the subtitle are only in the Word file's properties. The web page shows both above the text. A test in `lib/export/docx.test.ts` states that they stay out of the Word text, so this needs a decision first.
2. A code block is ordinary text. `remark-docx` prints "code node is not supported without plugins, falling back to text".

The renderer is `lib/export/docx-render.ts`. The web and the Mac app share it.

Close this when the title decision is recorded and a code block has a fixed-width font and keeps its lines in Word.
