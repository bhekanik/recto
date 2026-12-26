# Milkdown 7.21 builds lists with string attributes

Status: `prosemirror-model` is held at `~1.25.11` and `prosemirror-view` at `~1.42.4`.

`@milkdown/preset-commonmark` 7.21.2 declares list `spread` as a boolean and then passes the string `"false"` or `"true"` when it parses Markdown. `prosemirror-model` 1.25.12 validates attributes on node creation, so with it every bullet and ordered list is dropped from the rich editor. `lib/editor/milkdown/seed.test.ts` fails when that happens.

`prosemirror-view` 1.42.5 and later require `prosemirror-model` 1.25.12 or later, so the two move together. 1.42.4 already closes GHSA-c8x8-7fp4-3x9w.

To lift the hold, upgrade the `@milkdown/*` packages to a version that passes booleans (7.27.0 does), then check the four editor modes, list round trips and copy and paste.
