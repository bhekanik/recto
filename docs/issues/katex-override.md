# `katex` is forced past the range that `mermaid` asks for

Status: worked around with an override in `package.json`.

`remark-docx@0.3` depends on `mermaid@11`, and `mermaid@11` asks for `katex@^0.16`. The fix for [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7) is only in `katex` 0.18.2 and later.

The override pins `katex@0.18.10`. Do not use 0.18.11: its publisher marked it as released by mistake with breaking changes.

The app does not load `mermaid`. The Word export uses `remark-docx` without its `mermaid` plugin. `mermaid` 12.2 moved to `katex` 0.18 with no code change.

Close this, and remove the override, when `remark-docx` is on a version that asks for `mermaid` 12.2 or later.
