# Mac and web feature coverage

At `5648a501`, the two command registries shared 92 IDs, including 13 formatting actions. Web had 106 commands and Mac had 102. By `67005ad2` (after the parity pass in PR #216 and language controls in PR #220), [the inventory](commands.json) tracks 118 shared commands, 3 web-only commands (121 total), 11 Mac-only commands (129 total), and 25 synced account preferences.

[The inventory](commands.json) lists each command once and tracks all 25 account preferences. [Vitest](../../lib/keyboard/parity.test.ts) checks the web registry. [The Mac tests](../../apple/RectoApp/Tests/CommandPaletteTests.swift) check the native registry and the keys that Mac sends. When adding a command, implement it on both platforms or explain the platform difference here.

## Test the result in both apps

Count a row as passed only when both apps produce the expected result. A matching command name alone earns no credit. Use disposable accounts and documents for destructive actions. Record the build, test results and any failed step with the release.

| Workflow | Gap at baseline | Release check |
| --- | --- | --- |
| Library | Mac lacked rename and delete controls. Web searched titles. | Find an unsynced draft by an accented word in its body, rename it and confirm the new title elsewhere. Cancel deletion, then delete a synced test draft. |
| Sharing | Mac owners could invite people but guests could not review. | Invite a guest, comment, submit a suggestion and resolve it as owner. Revoke access and verify the guest loses the document. |
| Account | Mac lacked account deletion. | Confirm unsynced changes block deletion. Check typed confirmation and cancellation on a test account. |
| Preferences | Mac saved preferences locally. | Change the dictionary, writing goal and reading font. Check the other app, sign out and verify another account has its own values. |
| Workspace | Mac lost splits at launch. | Open beside, move focus in each direction, switch modes and reopen. Check each device restores its own panes. |
| Document fields | Mac required source edits. | Edit title, subtitle, subject and preheader. Inspect the email preview and check that unrelated front matter survives. |
| Images | Mac lacked inline uploads. | Paste and drop an image into an owned draft. Type before the insertion point while it uploads and verify the result after sync. |
| Writing checks | Mac ran fewer checks. | Check spelling and style offline, ignore a rule, add a word and verify both preferences after sync. |
| Lab | Mac lacked three review passes. | Run proofread, tone and metaphor reviews against the same draft. Inspect the cited passages and add a flag. |
| Assist and history | Mac lacked key management and recovery. | Replace and remove a key, recover an interrupted request and verify settled suggestions stay settled after reopening history. |
| Word export | Mac required a synced copy. | Export with unsynced edits and a ghosted passage. Confirm the Word file includes the edits and omits the passage. |
| Local files | Web required a library draft. | Open a Markdown file outside the library, edit in each writing mode, preview and save. Check for overwrite and unsaved change warnings. |
| Display | Web lacked sheet and compact status options. | Change the sheet, status bar and pinned notes. Reopen the app and check the choices. |

## Platform differences

Web offers download and open-in-Mac commands. Mac opens the web version and can register as the default Markdown editor. On the web, use `/local`. Browsers without write access save a new copy.

The web document picker corresponds to Mac library search. Mac lists sidebar, focus, settings and sign-out controls in its palette. Web exposes these through keyboard shortcuts or visible controls. Window layouts stay on each device.
