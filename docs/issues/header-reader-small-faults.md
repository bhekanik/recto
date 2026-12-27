# Small faults left in the readers of a draft header

Status: open. Found by the reviews of pull request #176. All of them were there before the header rule changed, and they need unusual text. No words are lost.

## The Mac header reader does not check the YAML

`Frontmatter.swift` in `RectoEditor` reads the header line by line. The web and `RectoCoreJS` use `js-yaml`. The Mac header view and exports then show a title that the web does not, or miss one. No text changes.

| Block between the `---` lines | Mac header view | Web |
|---|---|---|
| `An opening scene.`, `- a` or `# Heading comment` | a header | text |
| `title: a: b` | title `a: b` | text, because the YAML has an error |
| a blank line, then `title:foo` | title `foo` | text |
| `title: One`, then `title: Two` | title `One` | text, because the key is there twice |
| a blank line, then `"title": My book` | no header | title `My book` |
| a blank line, then `{ title: My book }` | no header | title `My book` |
| a blank line, then `title: null` | title `null` | no title |

The fix is to call the rule in `MarkdownHeader.swift` from `Frontmatter.parse`. Do it with the change in [the engine](mac-editor-hides-an-opening-passage.md), because the engine hides these blocks today.

## Mixed line ends after Rich tidies a passage in a Windows draft

`normalizeMarkdown` and `joinTyped` read an opening passage between two rules as one `yaml` node. They write `\n` around it and keep `\r\n` inside it. `---\r\n\r\nNote: buy milk\r\n\r\n---` becomes `---\n\r\nNote: buy milk\r\n\n---`. The words stay. The fix is to give the node's value the line ends of the output.

## The Mac outline is one place off after a byte order mark

For `\uFEFF# Heading`, Swift's `Outline.parse` gives the heading at offset 1. The web and the shared bundle give 0, because `remark` removes the mark first. The fix is to use one of the two for all readers.

## Rich: a title added to a broken header turns the header into a heading

1. Open this draft in Rich. The header has an error, because the title has two colons.

   ```md
   ---
   title: a: b
   ---

   Body.
   ```

2. Type a title in the header fields, for example `Book`.
3. Remove the title again.

The draft now starts with `---` and `## title: a: b`. The words stay, but the block became a heading. `setMeta` in `lib/editor/milkdown/index.tsx` writes the whole draft again after a change to the header only. The fix is to leave the body alone in that case.

## A quote after an opening `---` gets a backslash

Found while the reading of an edit was made faster. It was there before that change.

`normalizeMarkdown` turns `---\n\nA.\n\n> a\n` into `---\n\nA.\n\n\\> a\n`. The first line is a rule, and no second rule closes it, so it is not a header. The quote below it becomes a paragraph that starts with `>`. Without the opening rule, the same quote stays a quote. The words stay.

The cause is not known yet. The result comes from `parseMarkdown` with `remark-frontmatter`, so start there.
