# A join of long texts is still slow with a link definition, a footnote or one huge code block

Status: open. Found in round 3 of the quality review (R3-P1). No words are lost.

When two windows both typed, `joinTyped` reads the three texts in pieces and reads equal pieces once (`lib/markdown/pieces.ts`). A definition (`[ref]: https://…` or `[^1]: …`) can change how a far block reads. So a text that holds `]:` is one piece, and so is a text whose first line is `---` with no second `---` line. Each different whole text in the join is then read in full.

A draft of 100 KB with one definition still takes about 0.8 s of CPU in the Node bench, against 1.0 to 1.3 s before the pieces. The join runs on the main thread, so the page does not answer in that time.

A draft that is mostly one huge code block with blank lines in it joins more slowly than before the pieces, when the change is near its start: 283 ms against 206 ms at 100 KB, 1,356 ms against 898 ms at 500 KB, and 3,904 ms against 811 ms when the first 400 KB have no blank line (Node, production build). The search for the end of the block reads its start again each time.

A fix for definitions must give the pieces the definitions of the whole text, and prove that the result is the same, byte for byte. Check it as the pieces were checked: random drafts, old code against new code.
