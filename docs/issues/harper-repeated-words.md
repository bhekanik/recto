# The grammar engine misses repeated words when a draft opens with a hyphen

Status: worked around in `lib/proofing/harper.ts`.

In `harper.js` 3.2.0, "The the" gets no mark if the draft opens with a phrase such as "A well-known shop" or "Our state-of-the-art kit". The rule skips a word next to a hyphen. It finds the word's position in its clause, but then looks at that position from the start of the draft. See `RepeatedWords::lint` in [`repeated_words.rs`](https://github.com/Automattic/harper/blob/v3.2.0/harper-core/src/linting/repeated_words.rs).

We put 100 plain words before the text we send, and move the positions back. The rule then looks at those words, which have no hyphens. On 50,000 words of this repository's documents, the other findings and the time stayed the same.

A clause with more than about 100 words can still hide a repeated word.

Close this when a Harper release fixes the rule. Then remove `LEAD_IN` and keep the tests.
