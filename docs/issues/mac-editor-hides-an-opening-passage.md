# The Mac editor hides an opening passage between two rules

Status: open. The change is in another repository, `bhekanik/swift-markdown-engine`, and needs approval there.

A draft can start with a passage between two rules:

```md
---

Note: buy milk

---

The rest of the draft.
```

Recto reads this block as text, not as a header ([blueprint 06 §4.3](../blueprint/06-markdown-dialect.md)). The Mac editor does not agree. In Rich and Preview it hides the passage, and no header shows it. Raw and Vim show it. The word count, the title and the exports on the Mac include it. The editor also hides a passage with no colon and a header with a syntax error.

It also takes `...` as the end of a header, and Recto does not. `Frontmatter.parse` still accepts `...`, so that the header view on the Mac shows the title of such a block. Without that, the engine would hide the block and nothing would show it.

No text is lost. The editor hides the characters with an attribute and keeps them in the string. `StorageFrontmatterTests` types below each passage in Rich and in Raw, and compares the Markdown.

## The cause

`Sources/MarkdownEngine/Parser/BlockParser.swift`, at the commit that Recto uses, `d2690b589c4838471ecc2df4c0025543056eaef9`. Two functions take every block from `---` to `---` or `...`:

- `frontmatterRange(in:)`, line 76. `MarkdownSemanticProjection.swift` line 185 also calls it.
- `frontmatterCloseIndex()`, line 458, inside `computeBlocks`.

## The change

1. Make one function that takes the text between the two fences and says if it is a header. Use the rule in `Frontmatter.parse` (`apple/Packages/RectoEditor/Sources/RectoEditor/Frontmatter.swift`): the block is text when its first line is blank, a later line is not blank, and no top-level key is `title`, `subtitle`, `subject` or `preview`.
2. Return `nil` from both functions when that function says the block is text. Do not take `...` as an end.
3. Do a full parse when an edit touches the lines from the first `---` to the closing fence. Today only an edit to a fence line does this (`isFrontmatterDelimiter`, lines 178 and 682). With the new rule, an edit to the first line or to a key can also change the answer.
4. Add the cases from `packages/editor-fixtures/header.json` to the engine's tests.

Then change the pinned commit in `apple/Packages/RectoEditor/Package.swift`, and add a test here that the passage is on show in Rich. In the same change, remove `...` from `Frontmatter.parse`, the test "shows the title of a block that ends with dots, which the engine hides", and the `...` exception in "reads a passage between two rules".

Close this when the Mac editor shows every block that has `"isHeader": false` in `header.json`.
