# The Mac does not say that it left out a document whose newest version has lost its parent

Status: open. Old, and it needs damaged data on the server.

If the newest version of a document has a parent that the server no longer has, and that version has no snapshot, nothing can rebuild its text. `SyncEngine.hydrate` does not store such a document, and it tries again on the next pass. The document is then missing from the library on the Mac, and only the log says why.

The server refuses to write such a version today (`canRebuildFrom` in `convex/documents.ts`, and `append` in `convex/docNodes.ts`), so only rows from before those checks, or damaged rows, can cause this. It was found in a test with made-up data, not in a real library.

Close this when the writer sees that the document could not be downloaded.
