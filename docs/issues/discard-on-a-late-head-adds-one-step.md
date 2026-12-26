# A discard on a head that has not arrived can add one extra version with the same text

Status: open. Small, and no text is lost.

A refused write has the same text as the head that another window just saved. If the writer discards the write before that head's row arrives, and then types before it arrives, the first edit stores the head's text once more. The history shows that text twice.

The same happens at once when the document has no `markdownHeadNodeId`, or it names another version, and the server's text is the late head's text. The discard then sends that text to History itself.

Close this when neither the discard nor the first edit on held text stores a version if the head, once it arrives, has the same text.
