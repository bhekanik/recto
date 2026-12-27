# The Word file leaves out the title

Status: open, waiting for a product decision. Found in the design review of release 22; the fault is older than that release.

The title and the subtitle are only in the Word file's properties. The web page shows both above the text. A test in `lib/export/docx.test.ts` states that they stay out of the Word text, so this needs a decision first.

The second fault in this issue is fixed: a code block now has a fixed-width font, a light shade and keeps its lines, spaces and tabs.

The renderer is `lib/export/docx-render.ts`. The web and the Mac app share it.

Close this when the title decision is recorded.
