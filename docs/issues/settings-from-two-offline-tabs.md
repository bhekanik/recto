# Two offline tabs of one account can lose a setting

Status: open. The fault is live. A repair was written for pull request #162 and taken out again, because it brought new faults.

Each tab writes all of its settings to `recto:account-settings:<user id>`. If one tab adds a dictionary word offline and the other changes the theme offline, the stored copy loses the word. The word is lost for good only if the first tab closes before it is online again.

Two related faults are also live:

- **A change before the first answer from the server.** If the writer changes the theme while the settings still load, the late answer replaces the change.
- **An old value over a newer one.** A tab that was offline can send its old theme after another tab saved a newer one.

## What the first repair showed

The repair kept the unsent keys of the other tab and listened to the `storage` event. The review then found that:

- on a new account, the unsent words of the other tab were lost when this tab saved the first settings;
- a late `storage` event could bring back a word that the writer had deleted;
- after the browser storage was cleared, a reload lost the change but a reconnect still sent it.

A repair needs to know when each setting changed, not only which settings are unsent.

Close this when tests with two tabs and a slow server show that no setting is lost, and that no deleted one comes back.
