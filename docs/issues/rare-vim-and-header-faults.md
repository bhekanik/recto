# Rare faults left in Vim, in the Mac header reader and in Rich

Status: open. Found by the reviews of pull request #176. All of them were there before that pull request, unless the text says otherwise, and nearly all of them need unusual text.

In the steps, 👨‍👩‍👧‍👦 is one character made of 11 UTF-16 code units, and 🇿🇦 is one made of 4.

## Vim: a repeat after an emoji counts code units

These steps delete or keep the wrong number of characters. In the first row, put the family in with the emoji picker or paste, so that it arrives as one input. The causes are in `@replit/codemirror-vim`: `repeatInsertModeChanges` counts `change[0].length`, and the visual repeat stores a distance in code units. A repeat after one selected character is right.

| Text | Keys | Result | Expected |
|---|---|---|---|
| `abcdef` | `R`, type 👨‍👩‍👧‍👦, `<Esc>`, `l`, `.` | the family twice, and `cdef` is gone | the family twice, then `cdef` |
| 👨‍👩‍👧‍👦🇿🇦`abcdef` | `vld`, `.` | empty line | `cdef` |
| `ab`👨‍👩‍👧‍👦🇿🇦`x` | `vld`, `.` | 🇿🇦`x` | `x` |

The fix is to store and repeat both counts in whole characters, with `nextCluster` from `packages/recto-vim-js/src/grapheme.js`.

## Vim on the web: a repeat also inserts an image that arrived while you typed

Found by the review of pull request #190. It was there before that pull request.

1. Open a document in Vim on the web, paste an image, and move to another line while it uploads.
2. Press `i` and type ` abc`. Let the upload finish, type ` def`, and press `<Esc>`.
3. Press `.` somewhere else. The text gets ` abc`, the image and ` def`. It must get only ` abc def`.

`@replit/codemirror-vim` records each change in Insert mode, and it has no supported way to leave one out. Its `onChange` ignores a change with an `origin` it does not know, but the adapter never sets `origin`, also not from the `source` of `replaceRange`. The fix is an option upstream. Recto could also set `origin` on the event in its own `change` listener, but that works only while its listener runs before Vim's.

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

## Vim on the Mac: an emoji cannot be typed in the `:` or `/` line

`packages/recto-vim-js/src/prompt.js` takes only keys of one code unit. `:s/👩/X/` then has an empty pattern, and Vim uses the last search.

## Vim on the web: `r` with an emoji writes half of it

Press `r` and put in 🔥 with one key event. `abc` becomes `a`, one half of the emoji, `c`. Upstream's `lastChar` takes the last code unit of the key. On the Mac nothing happens.

## Vim: the cursor after `p` on an emoji is on the emoji

1. Open `a👨‍👩‍👧‍👦b`. Press `y`, `l`, `l`, `p`. The text is right.
2. The cursor is on the emoji, not on the pasted `a`. `x` now deletes the emoji. `]p` does the same.

Upstream counts the character under the cursor as one code unit. Do not repair the cursor inside the paste again without the random test in `packages/recto-vim-js/test/random-characters.ts`: an earlier repair hid that a block paste deleted text.

## Vim: an emoji of two code units is counted wrong in two places

The cause is `updateSelectionForSurrogateCharacters` upstream. It adds one code unit to a selection that starts on such an emoji, also when it should not.

- **A motion after `v` can take one character too many.** Open `🎩ab` and press `v`, `F`, `a`, `d`. The result is `b`. It must be `ab`, because `Fa` finds nothing. `v`, `w`, `d` on `🎩a b` removes the space too. `v` and then the operator is right.
- **An operator whose motion does not move deletes the emoji.** Open `🎩c`, and press `dFb` or `d0` on 🎩. The emoji goes, but nothing should happen. Before pull request #176, the web deleted only half of it, which left a broken character. The Mac always deleted all of it.

Fixed (R3-M6): `<C-v>` on such an emoji made a block two columns wide, so `d`, `c`, `r` and `U` on several rows also changed the next letter. `toggleVisualBlock` in `characters.js` now keeps the block's edge at the start of the character. The two faults above are still open.

## Vim: a selection ends in the wrong place next to a wide character

Upstream moves and compares the ends of a selection in code units. The operators in `packages/recto-vim-js/src/characters.js` then take whole characters, so none is cut. The selection can still have one character too many or too few.

| Text | Cursor on | Keys | Result | Expected | Before #176 |
|---|---|---|---|---|---|
| `a`👨‍👩‍👧‍👦` b` | `a` | `ved` | `b` | ` b` | the same |
| 👨‍👩‍👧‍👦🇿🇦`ab` | 👨‍👩‍👧‍👦 | `2vd` | 🇿🇦`ab` | `ab` | the same on the Mac, cut on the web |
| `ab`, then 👨‍👩‍👧‍👦`cd` | `b` | `vjd` | `acd` | `ad` | the same on the Mac, cut on the web |
| `a`👨‍👩‍👧‍👦`b` | 👨‍👩‍👧‍👦 | `vi'd` | `ab` | `a`👨‍👩‍👧‍👦`b` | the same on the Mac, cut on the web |
| 👨‍👩‍👧‍👦, then `b c` | 👨‍👩‍👧‍👦 | `viwiWd` | an empty row, then `b c` | ` c` | ` c` |

- **`ve`.** `clipCursorToContent` moves the end off the second half of the emoji onto the next character. `vge` has the same cause.
- **A count before `v`.** `toggleVisualMode` adds the count to the column.
- **`j` and `k`.** They keep the column in code units.
- **A quote object that finds no quotes.** Upstream still changes the selection. On plain text it removes characters too: `vi'd` on the `?` of `a?b` leaves `b`.
- **`iW` or `aW` after another object.** Upstream goes to the next word only when the word is one code unit long. This last row was right before #176. Then, the selection held the emoji and one unit of the next row.

## Vim: a block of several rows has its columns in code units

A row takes the characters that start inside the block. A character that starts before it stays. This is right when the block starts at the same place in each row, but not always after a wide character in a row above. Some commands then change one character more or less than on plain text. Before #176, the web cut characters in two here.

The fix for this section and the one before it is to give Vim columns in whole characters. That is a change to upstream's position arithmetic.

## Vim: `*` and `#` find an accented letter by its first part

Open `b. é`, with `é` written as `e U+0301`, and put the cursor on the full stop. Press `v`, `*`, `d`. The result is `b`. With `é` as one code point it is `b é`. The cause is the accent that ends a word, as above: upstream sees the word `e`. An operator after `v`, `*` now takes the whole `é`. Before #176, the web took the `e` and left the accent, and some commands on the Mac did nothing.

## Vim on the web: `p` over a selection at the end of the text gives an error

Open `ab` with the cursor on `b`. Press `y`, `l`, `v`, `h`, `p`. The text is right, but the command stops with `RangeError: Invalid position`, and plain text does the same. Upstream keeps the length of the pasted text and looks for a place after the end (`updateLastSelection`).

## Vim: a group in `:s` can end inside an emoji

A dot is one code unit on the Mac and one code point on the web. `:s/(a..)(..b)/$1/` on the Mac, and `:s/(a.)(.b)/$1/` on the web, turn `a🇿🇦b` into `a` and one half of the flag. Pull request #176 did not change this.

## Vim: a block that is pasted over a visual selection loses text

Copy a block of two rows with `Ctrl-V`, `+`, `y`. Select a character with `v` and press `p`. On the web, the selected character goes and the command stops with an error. On the Mac, each character of the block goes into a row of its own. This happens with plain text too. Upstream treats the text of the block as a list of rows (`continuePaste`, the `blockwise` case in visual mode).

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
