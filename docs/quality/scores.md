# Recto quality scores

Measured with `e2e/quality/measure.mjs`. See [rubric.md](rubric.md) for what each number means.

| Dimension | Baseline `b7fccdf` | Round 1 | Round 2 | Round 3, two checks added | Round 4 | Round 5, merged |
|---|---|---|---|---|---|---|
| 1 Calm | 1.6 (35 controls at rest) | 10 (12) | 10 (12) | 10 (12) | 10 (12) | 10 (12) |
| 2 One place for side tools | 4.3 | 10 | 10 | 10 | 10 | 10 |
| 3 Reach | 5.0 | 10 | 10 | 10 | 10 | 10 |
| 4 Find | 3.8 | 10 | 10 | 10 | 10 | 10 |
| 5 Honest signals | 5.0 (3 of 6) | 10 (6 of 6) | 10 (6 of 6) | 10 (7 of 7) | 10 (7 of 7) | 10 (7 of 7) |
| 6 Open and write | 6.0 | 10 | 10 | 10 | 10 | 10 |
| 7 Plain names | 0.0 (42 of 106) | 10 (0 of 98) | 10 (0 of 98) | 10 (0 of 98) | 10 (0 of 98) | 10 (0 of 98) |
| 8 Accessible | 0.0 (36) | 10 (0) | 10 (0) | 10 (0) | 10 (0) | 10 (0) |
| 9 Phone | 6.7 | 10 | 10 | 10 | 10 | 10 |
| 10 Core journeys | 5.5 (6 of 11) | 10 (11 of 11) | 10 (11 of 11) | 9.2 (11 of 12) | 9.2 (11 of 12) | 10 (12 of 12) |
| **Overall** | **3.8** | **10** | **10** | **9.9** | **9.9** | **10** |

- The first run of round 1 scored 8.9: the script stopped in dimension 5 and found two accessibility faults. The column shows the run after both were fixed.
- The two checks added in round 3 were not run on the baseline.
- The check that fails in rounds 3 and 4 is "Switch views the moment you stop typing". It has two causes, both already in `b7fccdf`:
  - In a new document, body text typed within about half a second of the title was wiped when the title was saved, even without a view switch. PRs #89 and #95 fix this.
  - A view switch recorded history before the last words were reported, so Preview showed an older copy. PR #96 fixes this. The check now reads Preview as well.
- Round 5 is this branch merged locally with main `155e785`, PR #89 (`aa458be`) and PR #95 (`04757c4`). The four local browser specs also pass on that build: smoke, focus-mode, email-preview and image-roundtrip. #89 has since reached main as part of PR #96, which also fixes both causes, so this branch no longer needs #95.
- After round 5, a review of PR #97 found that closing the command palette, the document list or a question left focus nowhere, so typing did nothing. This branch had caused it. The new check "Closing a window returns you to where you were" scored 9.9 before the fix and 10 after it (13 of 13 journeys, on the round 5 build).
- Round 6 is this branch on main `4d3a22d`, with nothing else merged: 10 in every dimension. It first scored 29 of 30 in dimension 2. A document opened at the top with the caret at the end, so the page jumped when focus returned to it. Both opening paths now restore the saved caret, or start at the top.
