# A head that arrives late in an old document can add one extra version with the same text

Status: open. Small, and no text is lost.

An old document has no `markdownHeadNodeId`. If the row of its head is missing from a complete history for more than 3 seconds, and then arrives with the same text before the first edit, the server's text stays held on that head. The first edit then stores one extra version with the same text.

Close this when `reconcileRemote` releases the held text as soon as the head's own text is the same.
