# Rare faults left in Vim, in the Mac header reader and in Rich

Status: open. Found by the review of pull request #176. All of them were there before that pull request, and nearly all of them need unusual text.

In the steps, 👨‍👩‍👧‍👦 is one character made of 11 UTF-16 code units, and 🇿🇦 is one made of 4.

## Vim: a repeat after an emoji counts code units

These steps delete or keep the wrong number of characters. In the first row, put the family in with the emoji picker or paste, so that it arrives as one input. The causes are in `@replit/codemirror-vim`: `repeatInsertModeChanges` counts `change[0].length`, and the visual repeat stores a distance in code units.

| Text | Keys | Result | Expected |
|---|---|---|---|
| `abcdef` | `R`, type 👨‍👩‍👧‍👦, `<Esc>`, `l`, `.` | the family twice, and `cdef` is gone | the family twice, then `cdef` |
| 👨‍👩‍👧‍👦🇿🇦`abcdef` | `vld`, `.` | empty line | `cdef` |
| `ab`👨‍👩‍👧‍👦🇿🇦`x` | `vld`, `.` | 🇿🇦`x` | `x` |

The fix is to store and repeat both counts in whole characters, with `nextCluster` from `packages/recto-vim-js/src/grapheme.js`.

## Vim on the web: arrows and Backspace in Insert mode split a few characters

CodeMirror's own keys decide here, not Vim. They differ from `Intl.Segmenter` for Hangul letters in parts, for some Indic vowels and for a prefix mark.

1. Open `a가b`, with `가` written as `U+1100 U+1161`, in Vim on the web.
2. Press `A`, press the Left arrow two times, and type `X`. The text is `a`, `U+1100`, `X`, `U+1161`, `b`.
3. The same steps with `aकाb` (`U+0915 U+093E`) and with `U+0600` before a letter also split the character.

Backspace in Insert mode removes one part: `a👍🏽b` becomes `a👍b`, and `é` written as `e U+0301` becomes `e`. Many editors do this on purpose for accents.

The fix is to bind the arrows, Backspace and Delete in Insert mode to `previousCluster` and `nextCluster`, and to replace `CodeMirror.commands.cursorCharLeft`. Replace mode uses that command for Backspace.

## Vim: a combining accent ends a word

1. Open `résumé next`, with each `é` written as `e U+0301`.
2. Press `dw` at the start. The text is `sumé next`, not `next`.

`ciw`, `db` and `w` do the same. The letter `é` as one code point works. Upstream reads its word test once, when it loads (`wordCharTest`), so `CodeMirror.isWordChar` cannot change it later. The Mac could take the change in `packages/recto-vim-js/src/adapter.js`, but then the Mac and the web would differ. The fix is to replace the word motions and text objects in `packages/recto-vim-js/src/characters.js`, or to change the test upstream.

## Vim on the Mac: two faults with emoji

- **A visual block leaves out an emoji in its last column.** `RectoCM.setSelections` moves the end of each row back to the start of the character.
- **An emoji cannot be typed in the `:` or `/` line.** `packages/recto-vim-js/src/prompt.js` takes only keys of one code unit. `:s/👩/X/` then has an empty pattern, and Vim uses the last search.

## Vim on the web: a visual block changes one row only

1. Open two lines, `abcd` and `efgh`, in Vim on the web.
2. Press `Ctrl-V`, `j`, `r`, `-`. Only the second line changes. `d`, `I` and `A` on a block do the same.

`lib/editor/codemirror/editor.tsx` does not set `EditorState.allowMultipleSelections`, so the editor keeps only the last row of the block. The fix is to set it for Vim. Check typing, the caret and Assist with more than one caret first.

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
