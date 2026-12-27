# Two faults of "Discard and keep my text" that each need two rare things

Status: open. Both were found in the review of pull request #180.

## A reload straight after the discard can lose text from another window

The discard asks the server to keep the text that it replaces (`textSeenAt: 0`). Only the queue in memory holds this request. If the page reloads before the server answers, the recovered draft goes out without it. If another window saves a draft ahead of the same head in the 500 ms before that commit, the commit replaces the draft, and History does not get it. Live versions before #180 never sent the request.

Close this when the stored draft keeps the request, and a test reloads between the discard and the answer.

## A document just below the size limit is refused at every discard

This needs a head that cannot be read, a `markdownHeadNodeId` that is absent or names another version, and server text from 949,973 to 950,000 bytes. The discard first sends that text to History as a snapshot. With the empty patch, the row is above the limit, so the server answers `too_large` each time. The writer's short text stays in the browser and is not saved. The server's text is not changed.

Close this when the writer can save the short text, and the server's text is still kept.
