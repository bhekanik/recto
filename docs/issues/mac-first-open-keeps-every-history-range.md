# The first open of a long document on the Mac keeps every history range live

Status: open. It ends when the writer closes the document or switches apps.

A library from Recto for Mac 0.1.9 or earlier has no saved history position. The first open of each document therefore reads the whole history, and `followHistory` keeps each range subscribed until the document closes. The server sends only the page that changed, but the Convex client gives the app every page again on each save.

Measured with 5,000 versions of a 200 KB document (about 20 MB of history): 11 live ranges, and 11 pages decoded for each save. After the next open there are 2. The text is correct and the server does no extra work, so the cost is processor time and memory on the Mac.

Before this change, each save made the server send the whole history again, so this is still an improvement.

Close this when the ranges that were read are replaced by one near the end after the first full read. Late versions must still arrive (ADR-33).
