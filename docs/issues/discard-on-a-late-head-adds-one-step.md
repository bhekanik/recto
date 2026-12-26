# A discard on a head that has not arrived can add one extra version with the same text

Status: open. Small, and no text is lost.

A refused write has the same text as the head that another window just saved. If the writer discards the write before that head's row arrives, and then types before it arrives, the first edit stores the head's text once more. The history shows that text twice.

Close this when the first edit on held text stores no version if the head, once it arrives, has the same text.
