# A reviewer's second tab replaces the suggestions from the first

Status: open.

A reviewer who has the same shared draft open in two tabs, or on two devices, and suggests changes in both keeps only the changes from the tab that saved last. Each tab writes its suggestion on the node it opened with, and `reviewerAppend` moves the branch head to the newest node without checking that the node follows the current head.

ADR-54 does not fix this. It keeps text that was not sent, and merges it when the document opens. Here both tabs are open and the server has accepted both texts.

To fix it, `reviewerAppend` must refuse a node whose parent is not the current head of the caller's open branch, and the browser must then merge its text onto that head and send it again.

Close this when a test shows that suggestions from two tabs both reach the owner.
