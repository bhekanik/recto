# Recto quality rubric

See [Mac and web feature coverage](parity.md) for the cross-platform release checks.

Ten dimensions, ten points each. The overall score is their mean, capped at 9 while any dimension is below 8.
`e2e/quality/measure.mjs` computes every number from the running app. Nobody awards points by hand.

The targets were set on 2026-12-25, before any fix, against `b7fccdf`. Two checks were added after round 2, because the script gave 10 to builds that had two known faults: "The style check marks a very wordy draft" (dimension 5) and "Switch views the moment you stop typing" (dimension 10). "Closing a window returns you to where you were" (dimension 10) was added after round 5, when a review found that fault.

| # | Dimension | What the script measures | 10/10 means |
|---|---|---|---|
| 1 | Calm | Controls visible at rest with a document open at 1440×900 | 14 or fewer. Each extra control costs 0.4 |
| 2 | One place for side tools | For each side tool: same frame as the others, draft still editable, text not covered, status bar not covered, replaces the open tool | Every check passes for every tool |
| 3 | Reach | 18 jobs a writer can find by mouse in two clicks, without knowing a command name | 18 of 18 |
| 4 | Find | 24 plain-word searches in the command palette | The right command is in the top three for all 24 |
| 5 | Honest signals | Session words, daily total and streak after only opening a document, document name when nothing is open, on/off state shown for settings, style check marks a wordy draft | Every check passes |
| 6 | Open and write | New device opens the latest document, caret ready, first keystrokes kept, first-run writing in one click | Every check passes |
| 7 | Plain names | Command names that use internal words: toggle, mode, lint, Lab, visualizer, checkpoint, re-index, pane, preheader, slash pairs | None. Each costs 0.4 |
| 8 | Accessible | axe WCAG 2.2 AA and best-practice violations over the main surfaces, both appearances, desktop and phone | None. Each distinct rule × surface costs 0.5 |
| 9 | Phone | 390×844: no sideways scroll, targets at least 24 px, bars not clipped, side tools usable, 12 or fewer controls | Every check passes |
| 10 | Core journeys | Scripted end-to-end writing journeys, with browser-native dialogs counted as failures | Every journey passes |

## Limits

- The script proves structure and behaviour. It does not prove taste, so every round also includes a look at each screenshot.
- AI calls run against no provider in the local setup. The rubric checks that the entry points exist and are gated, not the quality of the output.
- Real accounts, production data and the Mac app are outside this rubric.
