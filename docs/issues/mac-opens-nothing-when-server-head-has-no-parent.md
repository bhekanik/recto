# The Mac stores a document that it cannot open when the server's head has lost its parent

Status: open. Old, and it needs damaged data on the server.

If the newest version of a document has a parent that the server no longer has, and that version has no snapshot, `SyncEngine.hydrate` rebuilds its text as empty. `materialize` in RectoHistory stops at a missing parent and returns an empty text; `materializedMarkdown` in RectoStore throws for the same data. The document is then in the library with an empty preview, and it fails to open with "Recto can't find this version on this Mac".

The server refuses to write such a version today (`canRebuildFrom` in `convex/documents.ts`, and `append` in `convex/docNodes.ts`), so only rows from before those checks, or damaged rows, can cause this. It was found in a test with made-up data, not in a real library.

Close this when `hydrate` refuses such a head, as it does for a head that is not in the history, and the writer sees that the document could not be downloaded.
