# The Word file leaves out the title

Status: closed. Found in the design review of release 22; the fault is older than that release.

Decision (2026-12-29): Word `.docx` export includes the frontmatter title and subtitle at the top of the document body, matching the web page and HTML export, while keeping them in the Word file properties (`dc:title` and `dc:description`).

Fixed in `lib/export/docx-render.ts` (shared by web, Convex, and the Mac `recto-word.js` bundle):

- Frontmatter `title` renders at the top of the body using the Word `Title` style, frontmatter `subtitle` renders underneath using a `Subtitle` style, and a horizontal rule separates the header from the body.
- Blank or omitted frontmatter title/subtitle emits no empty header paragraph or divider, and documents without frontmatter keep their body unchanged without duplicating a leading heading.
- Code blocks keep their fixed-width `Courier New` font, light shading, lines, spaces, tabs, and list/quote indentation.
