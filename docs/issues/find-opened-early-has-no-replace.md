# Find has no Replace row if the writer opens it before the document takes typing

Status: open. Small.

While a document opens, Raw and Vim are read only (ADR-44, rule 6). If the writer opens Find in that time, the panel has no Replace row. The row does not come when the editor takes typing. It is there after the writer closes Find and opens it again.

`@codemirror/search` decides this once, when it makes the panel. To make the panel again, Recto must also put back the focus, the search text and the caret in the search field. If it does not, the next key replaces what the writer typed there.
