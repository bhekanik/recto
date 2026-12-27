# 14 — Technical Decisions (ADR)

> This file is the **architecture decision record** for Recto. It documents *why* each major architecture and library choice was made, and *which alternatives were rejected and on what evidence*. It is the citeable backing for the locked decisions **D1–D15** in [`README.md`](./README.md) §3.
>
> If this file ever contradicts [`README.md`](./README.md), the README wins (per its own rule). These ADRs **must not** contradict D1–D15; where a decision below restates a locked decision, it expands the reasoning, it does not change the choice.
>
> **Reading guide.** Each entry follows one fixed template:
> **Context → Decision → Alternatives rejected → Rationale → Consequences → References**.
> "References" are URLs to primary sources (issues, docs, specs) plus the sibling blueprint files that depend on or detail the decision.

---

## Decision index

| ADR | Title | Locks / supports |
|-----|-------|------------------|
| [ADR-01](#adr-01--canonical-format-is-markdown-remark-mdast-not-prosemirror-json) | Canonical format is Markdown (remark MDAST), not ProseMirror JSON | D1, D2 |
| [ADR-02](#adr-02--reject-convert-on-every-mode-switch) | Reject convert-on-every-mode-switch | D2 |
| [ADR-03](#adr-03--rich-text-engine-is-milkdown) | Rich-text engine is Milkdown | D3 |
| [ADR-04](#adr-04--raw--vim-engine-is-codemirror-6--replitcodemirror-vim) | Raw + Vim engine is CodeMirror 6 + `@replit/codemirror-vim` | D4 |
| [ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer) | Reject `@convex-dev/prosemirror-sync` as the sync/canonical layer | D10 |
| [ADR-06](#adr-06--reject-yjs--crdt-for-sync) | Reject Yjs / CRDT for sync | D10 |
| [ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string) | Sync is a Convex debounced last-write-wins snapshot of the canonical Markdown string | D10, D11 |
| [ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree) | Undo is a custom model-level branching tree | D8 |
| [ADR-09](#adr-09--undo-tree-and-version-control-share-one-append-only-store-but-keep-distinct-semantics) | Undo tree and version control share one append-only store but keep distinct semantics | D8, D9 |
| [ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable) | Cloud-persisted undo tree is tractable because `docNodes` are append-only/immutable | D8, D10 |
| [ADR-11](#adr-11--app-stack-is-nextjs-app-router--bun--typescript-strict--better-auth--convex) | App stack is Next.js (App Router) + bun + TypeScript strict + Better Auth + Convex | D12, D14 |
| [ADR-12](#adr-12--ui-is-tailwind-v4--shadcn-primitives--oklch-dark-only) | UI is Tailwind v4 + shadcn primitives + OKLCH, dark-only | D13 |
| [ADR-13](#adr-13--rich-text-export-is-html-rtf-is-skipped-docx-is-optional-and-later) | Rich-text export is `.html`; `.rtf` is skipped; `.docx` is optional and later | — |
| [ADR-14](#adr-14--clipboard-writes-one-clipboarditem-with-texthtml--textplain) | Clipboard writes one `ClipboardItem` with `text/html` + `text/plain` | — |
| [ADR-15](#adr-15--phase-0-spike-a-live-two-mode-bridge-confirmed) | Phase 0 Spike A: live two-mode bridge **confirmed** | D6 |
| [ADR-16](#adr-16--phase-0-spike-b-cloud-undo-tree-confirmed) | Phase 0 Spike B: cloud undo-tree DAG **confirmed** | D8 |
| [ADR-17](#adr-17--phase-1-foundation-deviations-reconcile-in-phase-34) | Phase 1 foundation deviations (reconcile in Phase 3–4) | — |
| [ADR-18](#adr-18--shadcn-ui-is-the-component-system-compose-dont-reinvent) | shadcn/ui is the component system; compose, don't reinvent | D13, P3 |
| [ADR-19](#adr-19--one-edit-is-one-transaction-documentscommitedit) | One edit is one transaction: `documents.commitEdit` | D8, D10 |
| [ADR-20](#adr-20--light-theme-paper-palette--appearance-setting-reverses-d13) | Light theme: Paper palette + appearance setting, reverses D13 | **Reverses D13**; locks D-N5 |
| [ADR-30](#adr-30--a-reviewer-continues-from-their-own-open-suggestions) | A reviewer continues from their own open suggestions | plan 010 |
| [ADR-33](#adr-33--the-mac-reads-history-from-where-it-stopped) | The Mac reads history from where it stopped | D8, D10 |
| [ADR-40](#adr-40--accepting-suggestions-is-a-three-way-merge-of-what-the-owner-reviewed) | Accepting suggestions is a three-way merge of what the owner reviewed | plan 010 |
| [ADR-41](#adr-41--a-stored-draft-is-judged-by-its-place-in-the-undo-tree) | A stored draft is judged by its place in the undo tree | D8, D10, D11 |
| [ADR-42](#adr-42--the-nightly-sweeps-run-in-bounded-steps-and-delete-only-on-complete-evidence) | Nightly sweeps run in bounded steps and delete only on complete evidence | — |
| [ADR-43](#adr-43--rich-mode-keeps-the-text-it-was-given) | Rich mode keeps the text it was given | D1, D2, D11 |
| [ADR-45](#adr-45--the-mac-tells-its-own-text-from-the-servers) | The Mac tells its own text from the server's | D8, D10, D11 |
| [ADR-46](#adr-46--typing-costs-one-serialization-per-pause) | Typing costs one serialization per pause | D8, D11, D15 |
| [ADR-47](#adr-47--the-editors-load-after-the-studio) | The editors load after the studio | D3, D4, D5, D11 |
| [ADR-48](#adr-48--a-request-that-never-settles-frees-its-text-after-31-minutes) | A request that never settles frees its text after 31 minutes | — |
| [ADR-49](#adr-49--a-review-reads-only-the-versions-it-needs-and-one-open-review-has-a-limit) | A review reads only the versions it needs, and one open review has a limit | plan 010 |
| [ADR-50](#adr-50--one-side-panel-and-three-menus) | One side panel and three menus | P2, P3 |
| [ADR-51](#adr-51--commands-are-named-for-what-the-writer-gets) | Commands are named for what the writer gets | P2 |
| [ADR-53](#adr-53--deletion-is-limited-by-bytes-and-ends-reviewers-access-first) | Deletion is limited by bytes and ends reviewers' access first | — |
| [ADR-54](#adr-54--a-reviewers-unsent-text-stays-on-the-device-and-the-head-never-moves-to-a-suggestion) | A reviewer's unsent text stays on the device, and the head never moves to a suggestion | P1 |
| [ADR-55](#adr-55--a-failed-live-query-never-takes-the-editor-away) | A failed live query never takes the editor away | — |
| [ADR-57](#adr-57--an-edit-in-rich-reads-and-writes-only-the-blocks-it-changed) | An edit in Rich reads and writes only the blocks it changed | D1, ADR-43 |

---

## ADR-01 — Canonical format is Markdown (remark MDAST), not ProseMirror JSON

**Status:** Accepted. Locks **D1** ("Canonical document model = remark MDAST in memory; persisted as a Markdown string in Convex") and underpins **D2**.

### Context

Recto is "one piece of writing, edited through four interchangeable lenses": rich text, raw Markdown, Vim, and preview ([`README.md`](./README.md) §1, [`01-product-overview.md`](./01-product-overview.md)). Two of those four lenses — raw Markdown and Vim — are *plain-text Markdown* surfaces. The product's first principle on losslessness is absolute: *"A document that round-trips rich → raw → rich must come back byte-stable within the supported dialect"* ([`README.md`](./README.md) §4.3).

A WYSIWYG editor needs a structured tree to render and edit. The architectural fork is: **what is that tree, and what is the truth at rest?** There are exactly two coherent answers.

1. **ProseMirror JSON canonical (PM-JSON-canonical).** The rich editor's `ProseMirror` document is the source of truth; Markdown is produced *from* it by a serializer when the raw/Vim lens needs text, and parsed *back into* it when text is edited.
2. **Markdown / remark MDAST canonical.** The Markdown abstract syntax tree (MDAST, from the `remark`/`unified` ecosystem) is the source of truth; the rich editor edits that tree directly, and the raw/Vim lenses edit its serialized string form.

### Decision

The canonical document is a **remark MDAST**, held in memory while editing and persisted to Convex as a **Markdown string** (`documents.markdown`, see [`03-data-model.md`](./03-data-model.md)). Every lens is a *view* (projection) of that one model:

- **Rich text** edits the MDAST directly (via Milkdown — see [ADR-03](#adr-03--rich-text-engine-is-milkdown)).
- **Raw Markdown** and **Vim** edit the serialized canonical Markdown string (via CodeMirror 6 — see [ADR-04](#adr-04--raw--vim-engine-is-codemirror-6--replitcodemirror-vim)).
- **Preview** renders the MDAST to HTML via `remark-rehype` + `rehype-sanitize` ([`README.md`](./README.md) §2, D5).

### Alternatives rejected

- **PM-JSON-canonical.** Make ProseMirror JSON the truth; treat Markdown as a derived serialization. **Rejected.** This is the standard architecture for rich-text-first products (and is what `@convex-dev/prosemirror-sync` forces — see [ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer)), but it makes the raw-Markdown and Vim lenses second-class citizens: every plain-text edit must survive a *parse → PM doc → serialize* trip, and the serializer is a lossy, opinionated re-emission of Markdown, not a preservation of what the user typed. The whitespace, list markers, fence styles, and link reference forms the user authored are not invariants of a ProseMirror document; they are reconstructed by the serializer's defaults.

### Rationale

MDAST-canonical is **the only path** that simultaneously satisfies all three of Recto's hard requirements:

1. **Lossless rich ↔ Markdown.** Because the rich editor's own document model *is* the MDAST (ADR-03), there is no rich→Markdown "conversion" at all — editing rich text is editing the canonical tree. The serialized string is produced once, by one serializer (`remark-stringify`), under explicit normalization rules ([`06-markdown-dialect.md`](./06-markdown-dialect.md)), so "round-trip" means `serialize(parse(markdown)) === normalize(markdown)` — a single, testable identity, not a two-engine reconciliation.
2. **Raw Markdown is first-class.** The raw lens edits the *actual* canonical string; there is no hidden rich model that must be re-derived. What the user types in raw mode is the document.
3. **Vim is first-class.** Vim is keybindings over a plain-text buffer ([ADR-04](#adr-04--raw--vim-engine-is-codemirror-6--replitcodemirror-vim)); it requires a real text surface, which the canonical string is, natively. Under PM-JSON-canonical, Vim would operate on a *projection* of a ProseMirror doc, re-parsed on every change — the worst case for cursor stability and losslessness.

This is the design that makes [`README.md`](./README.md) §2 ("There is a single canonical document. Every mode is a view of it. Modes never convert between two competing formats.") literally true.

### Consequences

- The persistence unit is a small Markdown string, which comfortably fits Convex's ~1 MiB per-value ceiling for articles ([`03-data-model.md`](./03-data-model.md), [`README.md`](./README.md) §5 non-goals).
- The rich editor is constrained to constructs expressible in the supported Markdown dialect — there are **no** rich-only features without a Markdown representation ([`README.md`](./README.md) §8, [`06-markdown-dialect.md`](./06-markdown-dialect.md)). This is a feature, not a limitation: it is what keeps "lossless" honest.
- The live two-mode bridge ([`05-lossless-bridge.md`](./05-lossless-bridge.md)) uses the MDAST as its single bus between the two editor engines, rather than reconciling two competing canonical formats.
- Preview never drifts, because it renders the same AST rather than re-parsing with a second parser ([`README.md`](./README.md) §6 stack table).

### References

- [https://milkdown.dev/](https://milkdown.dev/) — Milkdown; its document model is a remark MDAST.
- [https://quarto.org/docs/visual-editor/markdown.html](https://quarto.org/docs/visual-editor/markdown.html) — Quarto's "one canonical Markdown writer" approach; prior art for Markdown-as-canonical with a visual editor over it.
- Sibling files: [`02-architecture.md`](./02-architecture.md), [`03-data-model.md`](./03-data-model.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md).

---

## ADR-02 — Reject convert-on-every-mode-switch

**Status:** Accepted. Locks **D2** ("Modes are views of the canonical model, never format-to-format conversions").

### Context

Given two editor engines (rich and plain-text), the naive way to keep them "in sync" is to convert at the boundary: when the user switches from rich to raw, serialize the rich doc to Markdown and load it into the text editor; when they switch back, parse the text and rebuild the rich doc. Each editor keeps its *own* canonical state, and a conversion runs **on every mode switch**.

### Decision

Recto does **not** convert format-to-format on mode switch. There is one canonical model (the MDAST, [ADR-01](#adr-01--canonical-format-is-markdown-remark-mdast-not-prosemirror-json)); switching modes attaches a different *view* to the same model. The live two-mode bridge keeps the two views consistent keystroke-by-keystroke through the MDAST bus, not through a switch-time conversion ([`05-lossless-bridge.md`](./05-lossless-bridge.md), D6).

### Alternatives rejected

- **Convert-on-every-mode-switch (two competing canonical states, reconciled at the boundary).** **Rejected** on documented evidence of *progressive round-trip degradation* — small, compounding mutations introduced by each conversion that accumulate over repeated switches until the document visibly drifts.

### Rationale

Convert-on-switch is a known, reproducible failure mode in the rich-text ecosystem, not a theoretical concern:

- **TipTap issue #7147** documents that round-tripping content through TipTap's Markdown layer is *not* stable — content mutates across the serialize/parse boundary, so repeatedly crossing it degrades the document. This is the exact mechanism a convert-on-switch design would invoke on *every* mode toggle.
- **RStudio issue #8030** documents a *destructive* switch in the RStudio visual (WYSIWYG) ↔ source editor: switching modes could silently alter or lose content. This is the canonical real-world "the conversion ate my document" report.

The ecosystem's convergent answer to both is **one canonical model with a single canonical writer; modes are views**. **Quarto's visual editor** is built on precisely this principle: a single canonical Markdown representation that the visual and source editors both project from, with one deterministic Markdown *writer* — so switching surfaces never re-derives a competing truth and never accumulates drift. Recto adopts that architecture wholesale (ADR-01).

Crucially, with one canonical model the only correctness identity to prove is the *serializer's* round-trip (`serialize(parse(md)) === normalize(md)`), which is unit-testable against a property corpus ([`06-markdown-dialect.md`](./06-markdown-dialect.md)). With convert-on-switch you must instead prove that *two independent engines'* conversions are mutually inverse across arbitrary edit histories — which is exactly what TipTap #7147 and RStudio #8030 show is not reliably true.

### Consequences

- Mode switches are instant and lossless ([`README.md`](./README.md) §4.3–4.4): they are view re-attachments, with no parse/serialize round-trip on the hot path.
- The two-mode bridge becomes the place where rich↔raw consistency is enforced live; it is origin-guarded and throttled, diff-based, and cursor-preserving ([`05-lossless-bridge.md`](./05-lossless-bridge.md), §9.1 in [`README.md`](./README.md)). This is harder than a switch-time convert, which is why it is **spiked first in Phase 0** ([`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md)).
- Losslessness is verified by a single round-trip property-test corpus, not by exhaustively testing two engines against each other.

### References

- [https://github.com/ueberdosis/tiptap/issues/7147](https://github.com/ueberdosis/tiptap/issues/7147) — TipTap Markdown round-trip is not stable (serialize/parse mutates content).
- [https://github.com/rstudio/rstudio/issues/8030](https://github.com/rstudio/rstudio/issues/8030) — RStudio visual↔source editor destructive mode switch.
- [https://quarto.org/docs/visual-editor/markdown.html](https://quarto.org/docs/visual-editor/markdown.html) — Quarto: one canonical Markdown writer, visual + source as views.
- Sibling files: [`04-editor-modes.md`](./04-editor-modes.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md).

---

## ADR-03 — Rich-text engine is Milkdown

**Status:** Accepted. Locks **D3** ("Rich text engine = Milkdown (remark-backed ProseMirror)").

### Context

[ADR-01](#adr-01--canonical-format-is-markdown-remark-mdast-not-prosemirror-json) requires the canonical document to be a remark MDAST and requires rich editing to be *direct editing of that tree* — not a separate rich model that is serialized to Markdown afterward. The choice of rich-text engine is therefore constrained: it must be able to treat remark MDAST as its document model, or at minimum keep Markdown losslessly, at the edges, not just in the common case.

### Decision

The rich-text engine is **Milkdown** with `@milkdown/preset-commonmark`, `@milkdown/preset-gfm`, and the supporting remark plugins ([`README.md`](./README.md) §6 stack table). Milkdown is a ProseMirror-based editor whose document pipeline is built on `remark` — its parse/serialize path *is* the remark MDAST. Editing in Milkdown is editing the canonical tree.

### Alternatives rejected

- **TipTap.** **Rejected.** TipTap is an excellent ProseMirror toolkit, but in TipTap, Markdown is a **serialize/parse layer bolted onto a ProseMirror-canonical model** — it is lossy at the edges (see TipTap #7147 cited in [ADR-02](#adr-02--reject-convert-on-every-mode-switch)). Choosing TipTap would re-introduce the PM-JSON-canonical architecture that ADR-01 rejects.
- **Lexical.** **Rejected.** Meta's Lexical is promising but was **pre-1.0** with a weaker, less battle-tested Markdown round-trip story; its Markdown export/import is a transform layer, not the canonical model. Not a fit for a product whose *defining* promise is losslessness.
- **Slate.** **Rejected.** Slate has **no first-class Markdown** — its document is a custom JSON model and Markdown support is entirely community/userland. That is the opposite of "the document model *is* MDAST."
- **BlockNote.** **Rejected.** BlockNote is a **block-based** editor (a Notion-style block model); Markdown is a **lossy export**, not the canonical form. The block model imposes structure that does not map cleanly onto arbitrary CommonMark/GFM, so it cannot be the losslessness substrate.

### Rationale

Milkdown's document model **is** remark MDAST. This collapses the entire "rich → Markdown conversion" problem out of existence: there is no conversion, there is one tree. Every rejected alternative shares the same disqualifying property — Markdown is a *layer over a different canonical model* (PM JSON, Lexical state, Slate JSON, or BlockNote blocks), so each would reintroduce exactly the round-trip-degradation risk catalogued in [ADR-02](#adr-02--reject-convert-on-every-mode-switch). Milkdown is the only candidate where the rich editor's truth and Recto's canonical truth are the same object.

Milkdown is also ProseMirror underneath, which keeps the door open for using ProseMirror-native tooling (e.g. `prosemirror-recreate-steps` for applying external Markdown edits into the live rich doc without nuking the cursor — [`README.md`](./README.md) §6, [`05-lossless-bridge.md`](./05-lossless-bridge.md)).

### Consequences

- The rich editor is naturally constrained to the supported dialect (CommonMark + GFM + footnotes + frontmatter, [`README.md`](./README.md) §7–8, [`06-markdown-dialect.md`](./06-markdown-dialect.md)) — it can only produce nodes that exist in the MDAST it edits.
- Milkdown is ProseMirror-based, so its undo plugin (`prosemirror-history`) is *linear* — which is one of the reasons Recto builds a **custom branching undo tree at the model level** rather than relying on the editor's history (see [ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree)).
- The slash command palette and contextual formatting UI ([`README.md`](./README.md) §4.5, [`04-editor-modes.md`](./04-editor-modes.md)) are built with Milkdown's plugin surface.

### References

- [https://milkdown.dev/](https://milkdown.dev/) — Milkdown; remark-backed, ProseMirror-based, MDAST document model.
- [https://github.com/ueberdosis/tiptap/issues/7147](https://github.com/ueberdosis/tiptap/issues/7147) — evidence that TipTap's Markdown layer is lossy at the edges.
- Sibling files: [`04-editor-modes.md`](./04-editor-modes.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md), [`07-undo-tree.md`](./07-undo-tree.md).

---

## ADR-04 — Raw + Vim engine is CodeMirror 6 + `@replit/codemirror-vim`

**Status:** Accepted. Locks **D4** ("Raw + Vim engine = CodeMirror 6 + `@replit/codemirror-vim`").

### Context

Two of the four lenses — raw Markdown and Vim — are plain-text Markdown surfaces over the canonical Markdown string ([ADR-01](#adr-01--canonical-format-is-markdown-remark-mdast-not-prosemirror-json)). The Vim lens must provide **real** modal editing: distinct normal / insert / visual modes, not a partial emulation ([`README.md`](./README.md) §1.3). The surface must also stay lightweight — typing must never wait, and the bundle should not balloon ([`README.md`](./README.md) §4.4 "Snappy is a feature").

### Decision

The raw and Vim lenses share one text-editor engine: **CodeMirror 6** with `@codemirror/lang-markdown` and `@replit/codemirror-vim` ([`README.md`](./README.md) §6 stack table). The Vim lens is the raw lens with the `@replit/codemirror-vim` extension layered on; it provides real normal / insert / visual modes.

### Alternatives rejected

- **Monaco + `monaco-vim`.** **Rejected.** Monaco (the editor extracted from VS Code) is an **IDE-grade** editor: it carries a large bundle (roughly **2–5 MB**), is heavyweight for a prose surface, and `monaco-vim` is comparatively **lightly maintained**. Recto is a writing studio, not a code IDE; Monaco's language-service machinery is dead weight here, and its size directly contradicts the "snappy" principle.

### Rationale

CodeMirror 6 is **lightweight**, modular (you ship only the extensions you use), and `@replit/codemirror-vim` provides **real** modal editing — normal / insert / visual — rather than a thin shim. It is also **what Obsidian uses** for its editor with Vim support, which is the closest comparable "Markdown-first, Vim-capable" writing tool — strong evidence it is fit for purpose at prose scale and Vim fidelity. Sharing one engine across both plain-text lenses means the raw and Vim views are byte-identical surfaces over the same string, differing only by the presence of the Vim extension — which keeps the live bridge and cursor-preservation logic ([`05-lossless-bridge.md`](./05-lossless-bridge.md)) simpler.

### Consequences

- The bundle stays small relative to a Monaco-based design, protecting the snappy/instant-mode-switch contract ([`README.md`](./README.md) §4.4).
- CodeMirror 6's history (`@codemirror/commands` history) is **linear**, and `@replit/codemirror-vim` provides **no undo tree** — another reason undo is implemented at the model level as a custom branching tree (see [ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree)).
- Vim keymaps interact with Recto's global keymap and command palette; that interplay is specified in [`13-keyboard-commands.md`](./13-keyboard-commands.md).
- Markdown syntax highlighting in raw/Vim comes from `@codemirror/lang-markdown`, kept consistent with the dialect in [`06-markdown-dialect.md`](./06-markdown-dialect.md).

### References

- [https://github.com/replit/codemirror-vim](https://github.com/replit/codemirror-vim) — `@replit/codemirror-vim`; real normal/insert/visual modes for CodeMirror 6.
- Sibling files: [`04-editor-modes.md`](./04-editor-modes.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`07-undo-tree.md`](./07-undo-tree.md), [`13-keyboard-commands.md`](./13-keyboard-commands.md).

---

## ADR-05 — Reject `@convex-dev/prosemirror-sync` as the sync/canonical layer

**Status:** Accepted. Supports **D10** ("no `prosemirror-sync`").

### Context

Recto is on Convex (see [ADR-11](#adr-11--app-stack-is-nextjs-app-router--bun--typescript-strict--better-auth--convex)). Convex ships an official component, `@convex-dev/prosemirror-sync` (the `get-convex/prosemirror-sync` component), that syncs a ProseMirror document to Convex and is the obvious "batteries-included" choice for a ProseMirror-based editor. Because Milkdown is ProseMirror-based ([ADR-03](#adr-03--rich-text-engine-is-milkdown)), it would *appear* to drop in.

### Decision

Recto does **not** use `@convex-dev/prosemirror-sync` as its sync or canonical layer. Sync is a debounced last-write-wins snapshot of the canonical Markdown string instead (see [ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)).

### Alternatives rejected

- **`@convex-dev/prosemirror-sync` as the canonical/sync layer.** **Rejected** on three independent grounds (any one is sufficient):
  1. **It forces PM-JSON canonical.** The component's stored truth is the ProseMirror document (and its steps), not Markdown. Adopting it would make ProseMirror JSON the source of truth — directly violating [ADR-01](#adr-01--canonical-format-is-markdown-remark-mdast-not-prosemirror-json)/D1 and re-introducing the round-trip-degradation risk of [ADR-02](#adr-02--reject-convert-on-every-mode-switch). It **kills losslessness** for the raw/Vim lenses.
  2. **It is multi-writer machinery a single user does not need.** The component is built around **operational transformation (OT)** of ProseMirror steps to merge *concurrent* edits from multiple clients. Recto is explicitly single-user, sequential editing ([`README.md`](./README.md) §1, §5). The OT step-merging apparatus solves a problem Recto does not have, at the cost of complexity and the PM-JSON lock-in above.
  3. **It has no offline support yet.** As of **v0.2.4**, offline editing is on the component's roadmap, not shipped. Recto's "never lose a word" / "resume anywhere" promises ([`README.md`](./README.md) §4.1–4.2) want a clear local-owns-live story today, not a pending roadmap item.

### Rationale

The component is genuinely good infrastructure — for a *different* product: a multi-user, ProseMirror-canonical, collaborative editor. Recto is the opposite on every axis that matters here (single-user, Markdown-canonical, sequential). Adopting it would trade away the one property the whole product is built on (losslessness) to gain capabilities (concurrent multi-writer merge) the product has declared a non-goal. The correct call is to keep the Markdown string canonical and use a simple snapshot sync ([ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)).

### Consequences

- Recto owns its sync logic (a debounced mutation writing `documents.markdown`), which is small and fully under our control ([`10-sync-persistence.md`](./10-sync-persistence.md)).
- We forgo built-in real-time multi-client merge — acceptable, because it is a declared non-goal ([`README.md`](./README.md) §5).
- The undo tree is *also* not provided by this component (it would have given us linear PM history at best); Recto builds its own ([ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree), [ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable)).

### References

- [https://github.com/get-convex/prosemirror-sync](https://github.com/get-convex/prosemirror-sync) — the component; PM-canonical, OT-based, offline on roadmap (v0.2.4 at time of decision).
- [https://milkdown.dev/](https://milkdown.dev/) — Milkdown is ProseMirror-based (why the component superficially fits).
- Sibling files: [`10-sync-persistence.md`](./10-sync-persistence.md), [`02-architecture.md`](./02-architecture.md).

---

## ADR-06 — Reject Yjs / CRDT for sync

**Status:** Accepted. Supports **D10** ("no Yjs / CRDT").

### Context

The other mainstream answer to "sync a document and merge concurrent edits" is a **CRDT** (conflict-free replicated data type) — most prominently **Yjs** in the JS ecosystem, or `Automerge`. CRDTs let multiple replicas edit offline and merge automatically without a central server arbiter. They are the standard substrate for local-first collaborative editors.

### Decision

Recto does **not** use Yjs or any CRDT for document sync. Sync is a debounced last-write-wins snapshot of the canonical Markdown string ([ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)).

### Alternatives rejected

- **Yjs / CRDT (Automerge etc.) as the sync substrate.** **Rejected.** A CRDT exists to merge *concurrent, conflicting* edits across replicas. Recto is **single-user, sequential editing** ([`README.md`](./README.md) §1, §5): the realistic conflict surface is "same user, two devices, edits within the debounce window," which is rare and handled by last-write-wins plus the version-history safety net ([`10-sync-persistence.md`](./10-sync-persistence.md), plan risk register row "Same doc edited on two devices"). The CRDT's per-character metadata imposes ongoing **memory and complexity** costs (document state carries merge metadata that dwarfs the text) for a merge guarantee we do not need.
- Additionally, a CRDT undo manager (e.g. Yjs `UndoManager`) is **inherently linear/stack-based and replica-scoped** — it would **fight Recto's custom branching undo tree** ([ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree)), not support it. Layering a branching model-level undo DAG on top of a CRDT's own undo semantics is a direct architectural conflict.

### Rationale

CRDTs are the right tool for local-first multi-writer collaboration and offline-merge. Recto needs neither. The cost (memory overhead, conceptual complexity, and a built-in linear undo that conflicts with our branching tree) is unjustified for a single sequential writer. The simpler Markdown-string snapshot ([ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)) plus an append-only undo DAG that union-merges trivially ([ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable)) gives us cross-device resume and a robust history without CRDT machinery.

### Consequences

- No CRDT runtime, no per-character merge metadata in the persisted document. The persisted unit stays a plain Markdown string under the ~1 MiB ceiling ([`03-data-model.md`](./03-data-model.md)).
- We accept rare last-write-wins on the live document; version history is the recovery path ([`08-version-control.md`](./08-version-control.md), [`10-sync-persistence.md`](./10-sync-persistence.md)).
- The undo DAG's *append-only immutability* (ADR-10) gives us conflict-free cross-device merge for history specifically — getting the one property a CRDT would have provided where we actually want it (history), without paying CRDT costs on the live document.

### References

- [https://docs.yjs.dev/api/undo-manager](https://docs.yjs.dev/api/undo-manager) — Yjs `UndoManager`; stack-based/linear, replica-scoped (conflicts with a branching tree).
- [https://automerge.org/docs/reference/glossary/](https://automerge.org/docs/reference/glossary/) — Automerge / CRDT glossary; concurrency-merge model and its metadata costs.
- [https://www.inkandswitch.com/patchwork/](https://www.inkandswitch.com/patchwork/) — Ink & Switch on local-first/versioned editing; context for why branching history and CRDT merge are *separate* concerns.
- Sibling files: [`07-undo-tree.md`](./07-undo-tree.md), [`10-sync-persistence.md`](./10-sync-persistence.md).

---

## ADR-07 — Sync is a Convex debounced last-write-wins snapshot of the canonical Markdown string

**Status:** Accepted. Locks **D10** (sync mechanism) and depends on **D11** (editing performance model).

### Context

Having rejected both `@convex-dev/prosemirror-sync` ([ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer)) and CRDT sync ([ADR-06](#adr-06--reject-yjs--crdt-for-sync)), Recto needs a positive sync design that delivers "always saved, resume anywhere" ([`README.md`](./README.md) §1, §4.2) for a single sequential user, while never making typing wait on the network ([`README.md`](./README.md) §4.4, D11).

### Decision

Sync is a **Convex debounced last-write-wins snapshot of the canonical Markdown string**. The local editor **owns live editing state**; edits are buffered locally and flushed to Convex by a **debounced mutation** that overwrites `documents.markdown` (plus `wordCount`, `updatedAt`, and the undo pointer `currentNodeId`). The editor is **never a controlled component of a reactive query** — `useQuery` results hydrate the editor on open/idle only, never on every keystroke (D11, [`10-sync-persistence.md`](./10-sync-persistence.md), [`../plan/README.md`](../plan/README.md) "Performance contract").

### Alternatives rejected

- **`@convex-dev/prosemirror-sync`** — see [ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer).
- **Yjs / CRDT sync** — see [ADR-06](#adr-06--reject-yjs--crdt-for-sync).
- **Per-keystroke mutations / editor bound to `useQuery`.** **Rejected.** Writing on every keystroke burns Convex function calls and bandwidth and, worse, binding the editor's value to a reactive query result will **clobber the cursor** when the query re-runs (plan risk register: "Cursor clobbered by reactive sync"). Debounced flush + hydrate-on-open is the explicit performance contract.

### Rationale

- **It fits Convex's model and limits.** Convex uses **optimistic concurrency control (OCC)**: mutations run in serializable transactions and **retry** automatically on read/write conflicts. Because Recto is single-user and writes are debounced (not per-keystroke), conflicting concurrent writes to the same `documents` row are rare, so OCC retries stay negligible. Debouncing also keeps us well inside Convex's documented function-call, bandwidth, and value-size limits (~1 MiB per value).
- **Optimistic updates keep the UI snappy.** Convex's optimistic-update rules let the local mutation reflect immediately while the server confirms, reinforcing local-owns-live without a custom queue.
- **Last-write-wins is correct for this user model.** With one sequential writer, the only real conflict is two-devices-within-the-debounce-window — acceptably handled by LWW, with version history as the recovery net ([`08-version-control.md`](./08-version-control.md)).
- **The snapshot unit is small.** The canonical Markdown string for an article is far under the ~1 MiB ceiling; history lives in separate `docNodes` rows, never embedded ([`03-data-model.md`](./03-data-model.md), [ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable)).

### Consequences

- A refresh, crash, or device switch never costs text once a flush has landed; the debounce window is the only at-risk interval, mitigated by local persistence and the history safety net ([`10-sync-persistence.md`](./10-sync-persistence.md)).
- The editor and the reactive query are decoupled: hydrate-on-open/idle, debounced-write-out. This is the load-bearing rule for "snappy" (D11) and is restated as a hard convention in [`../plan/README.md`](../plan/README.md).
- Offline tolerance is bounded by what the local owner can buffer; full offline editing is not a v1 promise beyond the local-owns-live window ([`10-sync-persistence.md`](./10-sync-persistence.md)).

### References

- [https://docs.convex.dev/production/state/limits](https://docs.convex.dev/production/state/limits) — Convex limits (~1 MiB per value, function-call/bandwidth ceilings) the debounce respects.
- [https://docs.convex.dev/database/advanced/occ](https://docs.convex.dev/database/advanced/occ) — Convex optimistic concurrency control + retries; why debounced single-writer writes are safe.
- Sibling files: [`10-sync-persistence.md`](./10-sync-persistence.md), [`03-data-model.md`](./03-data-model.md), [`02-architecture.md`](./02-architecture.md); plan: [`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md), [`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md).

---

## ADR-08 — Undo is a custom model-level branching tree

**Status:** Accepted. Locks **D8** ("Branching undo tree (not linear), cloud-persisted as an append-only DAG").

### Context

Recto promises a **branching undo tree** — not linear undo ([`README.md`](./README.md) §1, D8). In a branching model, undoing and then typing something new does **not** discard the redo branch; it creates a *new* branch, and you can navigate back to any prior branch. This is the Vim "undotree" / Emacs `undo-tree` mental model. None of Recto's editor engines provide it.

### Decision

Undo is implemented as a **custom branching tree at the canonical-model level** (over the MDAST / Markdown string), persisted as an append-only DAG in `docNodes` ([`README.md`](./README.md) §7, [`07-undo-tree.md`](./07-undo-tree.md)). It is *not* delegated to any editor's built-in history.

### Alternatives rejected

- **`prosemirror-history`** (Milkdown's / ProseMirror's history plugin). **Rejected.** It is **linear** — a classic undo/redo stack; the redo branch is discarded on new input. No branching.
- **`@codemirror/commands` history** (CodeMirror 6's history). **Rejected.** Also **linear**, same limitation.
- **`@replit/codemirror-vim`'s undo.** **Rejected.** It maps Vim `u` / `Ctrl-r` onto the linear CodeMirror history; it provides **no undotree** despite Vim itself having one.
- **Any off-the-shelf branching-undo library for these engines.** **Rejected** — none exists that provides a branching undo DAG for the Milkdown/ProseMirror + CodeMirror 6 stack. (CRDT undo managers are linear too — [ADR-06](#adr-06--reject-yjs--crdt-for-sync).)

### Rationale

Every built-in history available to Recto's two engines is **linear**, and the one place modal-editing users *expect* a tree (Vim) does not expose one in `@replit/codemirror-vim`. Branching undo also has to be **shared across both editor engines** for one document and **persisted to the cloud** — neither editor's local, in-memory, linear history could satisfy that even if it were branching. Implementing undo at the canonical-model level (one tree per document, engine-agnostic) is the only design that gives a single branching history across both lenses *and* makes it persistable.

### Consequences

- Each meaningful edit appends an immutable node to `docNodes` (delta `patch` vs parent, occasional full `snapshot`, captured `selection`, `origin`), and `documents.currentNodeId` points at the current node ([`03-data-model.md`](./03-data-model.md)). Undo/redo is *navigation* of this DAG, not stack pops.
- The append-only immutability is exactly what makes cloud persistence and cross-device merge tractable ([ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable)).
- This shares a store with version control but keeps distinct semantics ([ADR-09](#adr-09--undo-tree-and-version-control-share-one-append-only-store-but-keep-distinct-semantics)).
- It is unproven enough to be **spiked first in Phase 0** ([`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md)); the visualizer and grouping/navigation UX are in [`07-undo-tree.md`](./07-undo-tree.md).

### References

- [https://docs.yjs.dev/api/undo-manager](https://docs.yjs.dev/api/undo-manager) — example of a mainstream undo manager that is stack-based/linear (what we are *not* doing).
- Sibling files: [`07-undo-tree.md`](./07-undo-tree.md), [`03-data-model.md`](./03-data-model.md), [`04-editor-modes.md`](./04-editor-modes.md); plan: [`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md), [`../plan/phase-4-history.md`](../plan/phase-4-history.md).

---

## ADR-09 — Undo tree and version control share one append-only store but keep distinct semantics

**Status:** Accepted. Locks the relationship between **D8** (undo) and **D9** (version control).

### Context

Recto has two history features: the **branching undo tree** ([ADR-08](#adr-08--undo-is-a-custom-model-level-branching-tree), D8) and **tagged versions** (auto + manual, D9). Both are "history." A tempting simplification is to fuse them into a single object — make a "version" just a named undo node and treat the whole thing as one timeline.

### Decision

The undo tree and version control **share one append-only store** — `docNodes` holds the immutable nodes; `versions` rows are *named references into* `docNodes` (`versions.nodeId` points at a `docNodes` node) ([`README.md`](./README.md) §7, D8/D9). But they keep **distinct semantics** and are **not fused into a single object**:

- **Undo tree:** *navigate*. Moving to a node makes it the current state; it is the editing-history surface.
- **Version control:** *additive restore*. Restoring a version does **not** rewind the timeline destructively — it produces a new state derived from the tagged node, preserving everything that came after ([`08-version-control.md`](./08-version-control.md)).

### Alternatives rejected

- **Fuse undo and versions into one object / one timeline.** **Rejected.** It conflates two genuinely different operations (transient navigation vs durable, named, additive restore) and would make "restore a version" destructive — exactly the trap mature tools avoid.

### Rationale

Sharing the underlying append-only store is efficient (versions are cheap pointers, not duplicated content) and consistent (a version always refers to a real, reproducible node). But the *semantics* must differ, and the entire industry has converged on **separating undo from versions and making restore additive**:

- **Figma** — version history is separate from undo; restoring a past version is additive (it becomes a new current state, history preserved).
- **Notion** — page version history is distinct from per-edit undo; restore is additive.
- **Google Docs** — "version history" / named versions are separate from `Ctrl-Z` undo; restoring a version is additive.
- **Obsidian** — file recovery / version snapshots are distinct from the editor's undo stack.
- **Yjs** — its `UndoManager` (undo) is explicitly a different mechanism from document snapshots/versions.

Recto follows the same separation. Fusing them would contradict this near-universal pattern and degrade the user's safety net (a restore that silently discards later work).

### Consequences

- `versions` is a thin index over `docNodes` (`kind: "auto" | "manual"`, `label`, `nodeId`), never a copy of content ([`03-data-model.md`](./03-data-model.md)).
- "Restore version V" creates new node(s) materialized from V's node and re-points `currentNodeId`, without deleting the branch the user was on ([`08-version-control.md`](./08-version-control.md)).
- The undo visualizer and the version list are different UIs over the same DAG ([`07-undo-tree.md`](./07-undo-tree.md), [`08-version-control.md`](./08-version-control.md)).

### References

- [https://www.inkandswitch.com/patchwork/](https://www.inkandswitch.com/patchwork/) — Ink & Switch on versioning vs editing history as distinct concerns.
- [https://docs.yjs.dev/api/undo-manager](https://docs.yjs.dev/api/undo-manager) — Yjs treats undo (UndoManager) separately from snapshots/versions.
- Sibling files: [`07-undo-tree.md`](./07-undo-tree.md), [`08-version-control.md`](./08-version-control.md), [`03-data-model.md`](./03-data-model.md).

---

## ADR-10 — Cloud-persisted undo tree is tractable because `docNodes` are append-only/immutable

**Status:** Accepted. Supports **D8** (cloud-persisted undo) and **D10** (Convex sync).

### Context

Persisting an undo tree to the cloud and keeping it correct across multiple devices sounds like a hard distributed-systems problem — normally you would reach for OT or a CRDT ([ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer), [ADR-06](#adr-06--reject-yjs--crdt-for-sync)). Recto has rejected both.

### Decision

The cloud-persisted undo tree is made tractable by a structural property: **`docNodes` are append-only and immutable** ([`README.md`](./README.md) §7, §9.2). Each node has a globally unique client-generated `nodeId` (ULID) and is never mutated after creation. Therefore:

- **Nodes union-merge across devices with no conflict** — merging two devices' `docNodes` sets is set union keyed by `nodeId`; since nodes are immutable, two devices can never produce *different* text for the *same* node. When retention has deleted a node's parent, the server's copy also holds the node's full text, and the merge keeps the copy that has it (`unionMerge`).
- **The current pointer is last-write-wins** — `documents.currentNodeId` is a single small scalar, resolved by LWW (consistent with [ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)).

### Alternatives rejected

- **OT / CRDT to reconcile undo history across devices.** **Rejected** — unnecessary given immutability (and rejected wholesale in [ADR-05](#adr-05--reject-convex-devprosemirror-sync-as-the-synccanonical-layer)/[ADR-06](#adr-06--reject-yjs--crdt-for-sync)). Immutable, uniquely-keyed nodes are the simplest possible "CRDT" for this shape (a grow-only set), without a CRDT runtime.
- **Mutable history rows.** **Rejected** — mutating nodes would reintroduce write-write conflicts and require true conflict resolution; immutability is precisely what removes that.

### Rationale

Immutability turns a hard merge problem into set union. A ULID-keyed, append-only node can be created independently on two devices and merged by inserting both — there is nothing to reconcile because no node is ever rewritten. The only mutable piece of state, the current pointer, is a single scalar where last-write-wins is acceptable (it just decides "which node is current right now," recoverable by navigating the tree or restoring a version). This is the same insight Ink & Switch and CRDT literature rely on for grow-only structures, applied narrowly to history where we *do* want conflict-free merge — without paying CRDT costs on the live document ([ADR-06](#adr-06--reject-yjs--crdt-for-sync)).

### Consequences

- `docNodes` is delta-encoded (`patch` vs parent) with periodic full `snapshot`s for fast materialization, stored as **separate rows**, never an embedded array — respecting Convex's per-value ceiling and growth limits ([`03-data-model.md`](./03-data-model.md), [`README.md`](./README.md) §7).
- History storage grows append-only, so a **retention policy** (cap depth; keep recent + all tagged versions; prune deep abandoned branches) is a planned mitigation, not an emergency ([`../plan/README.md`](../plan/README.md) risk register, [`07-undo-tree.md`](./07-undo-tree.md)).
- Cross-device merge correctness is verified by persistence/merge tests, **spiked in Phase 0** and hardened in Phase 4 ([`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md), [`../plan/phase-4-history.md`](../plan/phase-4-history.md)).

### References

- [https://docs.convex.dev/database/advanced/occ](https://docs.convex.dev/database/advanced/occ) — Convex OCC; append-only inserts of distinct rows minimize write conflicts.
- [https://docs.convex.dev/production/state/limits](https://docs.convex.dev/production/state/limits) — per-value/row limits driving "separate rows + delta + periodic snapshot."
- [https://automerge.org/docs/reference/glossary/](https://automerge.org/docs/reference/glossary/) — grow-only set / merge concepts underpinning union-merge.
- [https://www.inkandswitch.com/patchwork/](https://www.inkandswitch.com/patchwork/) — immutable history and merge as separate from live editing.
- Sibling files: [`07-undo-tree.md`](./07-undo-tree.md), [`03-data-model.md`](./03-data-model.md), [`10-sync-persistence.md`](./10-sync-persistence.md).

---

## ADR-11 — App stack is Next.js (App Router) + bun + TypeScript strict + Better Auth + Convex

**Status:** Accepted. Locks **D14** (app framework, bun, TS strict, ESM) and **D12** (Better Auth, single user, private).

### Context

Recto needs an app framework, runtime/package manager, backend, and auth. It is a private, single-user tool; the only reason it has auth at all is to scope cloud state to one identity ([`README.md`](./README.md) §1). The user has an existing, proven pattern source: `planetaryescape` (Convex + Next.js, Better Auth, bun, strict TS).

### Decision

The stack is **Next.js (App Router)** (mostly client components, SPA feel) + **bun** (runtime & package manager) + **TypeScript strict, ESM only** + **Better Auth** (single-user identity) + **Convex** (backend / reactive sync) ([`README.md`](./README.md) §6).

### Alternatives rejected

- **A different framework/backend/auth combination** (e.g. Vite SPA, a REST/SQL backend, a different auth provider as the default). **Rejected** as gratuitous divergence from the user's battle-tested `planetaryescape` pattern. Clerk is retained only as the documented **fallback** for auth, not the default ([`README.md`](./README.md) §6).
- **pnpm/npm for a fresh scaffold.** **Rejected** — bun is the project default for new scaffolds.

### Rationale

Matching the user's existing Convex + Next pattern source minimizes novelty risk and leans on conventions the user already trusts (retrieval-led, pattern-first). Convex provides the reactive queries and the "always saved, resume anywhere" substrate that the sync design ([ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string)) builds on. Next.js App Router gives an SPA feel with mostly client components, appropriate for an editor where the client owns live state (D11). Better Auth is sufficient for a single private identity; full collaboration auth is a non-goal ([`README.md`](./README.md) §5). Strict TypeScript + ESM is the project default and the language baseline for the whole codebase.

### Consequences

- Convex functions are the **only** write path to persistent state; the editor never writes directly, it calls debounced mutations ([`../plan/README.md`](../plan/README.md) conventions, [`10-sync-persistence.md`](./10-sync-persistence.md)).
- IDs use built-in `crypto.randomUUID()` / ULID for node ids — no `uuid` dependency ([`README.md`](./README.md) §6).
- Tooling: **Biome** for lint/format; scripts run under bun (`bun run dev | typecheck | biome check | test`) ([`../plan/README.md`](../plan/README.md) conventions).
- Foundation work (framework + Convex + Better Auth + dark shell + document CRUD) is **Phase 1** ([`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md)).

### References

- Sibling files: [`02-architecture.md`](./02-architecture.md), [`03-data-model.md`](./03-data-model.md), [`10-sync-persistence.md`](./10-sync-persistence.md); plan: [`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md).
- [https://docs.convex.dev/production/state/limits](https://docs.convex.dev/production/state/limits) — Convex platform constraints the app builds within.

---

## ADR-12 — UI is Tailwind v4 + shadcn primitives + OKLCH, dark-only

**Status:** Accepted, **partially superseded**. Locks the styling stack (Tailwind v4 + shadcn + OKLCH). Its dark-only clause — and D13 with it — is reversed by [ADR-20](#adr-20--light-theme-paper-palette--appearance-setting-reverses-d13).

### Context

Recto's identity is *"dark-only, typography-first, bespoke — the type is the UI"* ([`README.md`](./README.md) §1), *"premium and bespoke … not a templated shadcn default"* ([`README.md`](./README.md) §4.6). It needs a styling system and accessible component primitives, but must not look like an off-the-shelf shadcn template.

### Decision

UI uses **Tailwind v4** + **shadcn primitives** + an **OKLCH** color palette, and is **dark-only** — there is no light theme ([`README.md`](./README.md) §6, D13).

### Alternatives rejected

- **Shipping a light theme / theme toggle.** **Rejected at the time** — explicitly a non-goal ([`README.md`](./README.md) §5); dark-only was a locked decision (D13). Building a second palette was scope we deliberately did not take. **Reversed by [ADR-20](#adr-20--light-theme-paper-palette--appearance-setting-reverses-d13)** once plan 023 put Recto on Apple platforms, where appearance is a system axis.
- **Using shadcn defaults as the visual identity.** **Rejected** — the product principle is bespoke, not templated ([`README.md`](./README.md) §4.6). shadcn is used as accessible *primitives*, then restyled.
- **Non-OKLCH color (raw hex/HSL palette).** **Rejected** — OKLCH is the user's convention and gives perceptually-uniform control over a restrained dark palette, which matters for a typography-first dark UI.

### Rationale

Tailwind v4 + shadcn + OKLCH is the user's established convention (consistent with `planetaryescape`), so it is retrieval-led and low-risk. Dark-only halves the design and testing surface and sharpens the product's identity. OKLCH gives perceptually uniform lightness/chroma control, which is exactly what a restrained, premium dark palette needs. shadcn provides accessible primitives (focus management, ARIA) so we get a11y for free, then layer bespoke typography and motion on top so it does not read as a default template.

### Consequences

- Only one palette to design, build, and verify (dark). a11y/contrast is validated against the dark palette only ([`12-design-system.md`](./12-design-system.md)).
- The "bespoke design pass" (typography, layout, motion) is **Phase 5 polish** ([`../plan/phase-5-polish-and-export.md`](../plan/phase-5-polish-and-export.md)); shadcn primitives are restyled rather than used raw.
- Full palette, type scale, layout, motion, and a11y specifics live in [`12-design-system.md`](./12-design-system.md).

### References

- Sibling files: [`12-design-system.md`](./12-design-system.md), [`13-keyboard-commands.md`](./13-keyboard-commands.md); plan: [`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md), [`../plan/phase-5-polish-and-export.md`](../plan/phase-5-polish-and-export.md).

---

## ADR-13 — Rich-text export is `.html`; `.rtf` is skipped; `.docx` is optional and later

**Status:** Accepted; **amended 2026-07-05** (plan 020). `.docx` shipped via `remark-docx`, and the `html-to-docx` pin below is **superseded**: the original package has been unmaintained since 2023-03, and an HTML-input converter cannot produce real Word footnotes (HTML carries no footnote semantics), whereas `remark-docx` compiles the canonical MDAST directly. The `.rtf` rejection is permanent and unchanged. Detailed in [`11-clipboard-export.md`](./11-clipboard-export.md) §10.

### Context

Recto exports documents. Markdown export (`.md`) is trivial — it is the canonical string. The question is the **rich** export format: what file format do we offer for a styled document that other apps can ingest? The obvious candidates are `.html`, `.rtf`, and `.docx`.

### Decision

Rich export is **`.html`** (rendered from the canonical MDAST via `remark-rehype` + `rehype-sanitize`, the same pipeline as Preview). **`.rtf` is skipped.** **`.docx` is optional and later**, via `html-to-docx` if/when it is wanted ([`11-clipboard-export.md`](./11-clipboard-export.md)). *(The `html-to-docx` path was superseded when `.docx` shipped — see the 2026-07-05 amendment in Status.)*

### Alternatives rejected

- **`.rtf` export.** **Rejected** on two concrete grounds:
  1. There is **no maintained browser-side RTF generator** worth depending on; RTF generation in the browser means hand-rolling or adopting an unmaintained library — neither acceptable per "do it right."
  2. **UTF-16 ↔ 8-bit escaping pain.** RTF's encoding model (control words, `\uN` escapes, code-page handling) makes correct Unicode emission from JS strings (UTF-16) fiddly and error-prone — a poor cost/benefit for a format whose audience HTML already serves.
- **`.docx` now.** **Rejected for v1** — not skipped, just deferred. At the time this assumed `html-to-docx` could convert our exported HTML to `.docx` later with low marginal effort. *(Historical: when `.docx` shipped in plan 020, `remark-docx` replaced that assumption — see Status.)*

### Rationale

`.html` reuses the **exact** Preview pipeline (one renderer, no drift — [`README.md`](./README.md) §6), is universally pasteable/ingestible, and carries the document's structure and styling faithfully. `.rtf` adds a fragile, unmaintained dependency and Unicode-escaping risk for an audience HTML already covers. `.docx` is a reasonable future convenience that piggybacks on the HTML export, so deferring it costs nothing and avoids premature work.

### Consequences

- Export menu offers `.md` (canonical string) and `.html` (Preview pipeline) in v1 ([`11-clipboard-export.md`](./11-clipboard-export.md)).
- A future `.docx` is an additive feature layered on the existing HTML export via `html-to-docx`; no architecture change required. *(Held up: `.docx` landed additively in plan 020 with no architecture change — though from the MDAST via `remark-docx`, not from the HTML.)*
- No RTF code or dependency enters the tree.

### References

- [https://www.npmjs.com/package/remark-docx](https://www.npmjs.com/package/remark-docx) — `remark-docx`; the shipped `.docx` path (2026-07-05 amendment).
- [https://www.npmjs.com/package/html-to-docx](https://www.npmjs.com/package/html-to-docx) — `html-to-docx`; the originally pinned (now superseded) path for `.docx` from exported HTML.
- Sibling files: [`11-clipboard-export.md`](./11-clipboard-export.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md), [`12-design-system.md`](./12-design-system.md); plan: [`../plan/phase-5-polish-and-export.md`](../plan/phase-5-polish-and-export.md).

---

## ADR-14 — Clipboard writes one `ClipboardItem` with `text/html` + `text/plain`

**Status:** Accepted. Detailed in [`11-clipboard-export.md`](./11-clipboard-export.md).

### Context

Copying from Recto must paste correctly into both rich targets (email composers, Google Docs, Notion) and plain targets (other editors, terminals). A "copy" that only carries one representation forces the destination to guess or degrades the paste.

### Decision

Copy writes a **single `ClipboardItem`** to the async Clipboard API carrying **two MIME types simultaneously** — `text/html` (the rich rendering, from the Preview pipeline) **and** `text/plain` (the Markdown / plain text) — each provided as a `Blob`. (A separate "copy as Markdown" action explicitly puts Markdown into `text/plain`.) See [`11-clipboard-export.md`](./11-clipboard-export.md).

### Alternatives rejected

- **Single-representation copy** (only `text/html`, or only `text/plain`). **Rejected** — loses fidelity in whichever target prefers the other representation. One `ClipboardItem` with both types lets each destination pick its best fit.
- **Legacy `document.execCommand('copy')`.** **Rejected** — superseded by the async Clipboard API and `ClipboardItem`, which is the standard, multi-format-capable path.

### Rationale

`ClipboardItem` is designed to hold multiple representations of the same content keyed by MIME type, with values as `Blob`s; providing `text/html` + `text/plain` together is the canonical "rich + plain" clipboard pattern, so every paste target gets the representation it wants without a second copy action.

### Consequences

- **Safari transient-activation caveat.** Safari requires clipboard writes to occur within a user-activation gesture and is stricter about async work between the gesture and the write; the `ClipboardItem` Blobs must be prepared so the write happens within the activation window (in some cases passing a `Promise<Blob>` to satisfy Safari). This is a known, handled caveat documented in [`11-clipboard-export.md`](./11-clipboard-export.md), not a blocker.
- The `text/html` blob is generated by the same `remark-rehype` + `rehype-sanitize` pipeline as Preview and `.html` export ([ADR-13](#adr-13--rich-text-export-is-html-rtf-is-skipped-docx-is-optional-and-later)), so copy fidelity matches preview/export — one renderer, no drift.
- Clipboard + copy-as-markdown are **Phase 5** ([`../plan/phase-5-polish-and-export.md`](../plan/phase-5-polish-and-export.md)).

### References

- [https://developer.mozilla.org/en-US/docs/Web/API/ClipboardItem](https://developer.mozilla.org/en-US/docs/Web/API/ClipboardItem) — `ClipboardItem`; multiple MIME types as Blobs; Safari transient-activation behavior.
- Sibling files: [`11-clipboard-export.md`](./11-clipboard-export.md), [`12-design-system.md`](./12-design-system.md), [`13-keyboard-commands.md`](./13-keyboard-commands.md).

---

## ADR-42 — The nightly sweeps run in bounded steps and delete only on complete evidence

**Status:** accepted (2026-12-25).

### Context

`retention.sweep` and `files.orphanSweep` read whole tables in one transaction, so both failed once the deployment held 32,000 history nodes. The orphan sweep also searched only draft text and history, so it deleted images used only in Overflow. A history patch trims the shared prefix and suffix, so a node's image URL can appear whole in no stored row.

### Decision

- Each sweep is a chain of scheduled steps with its state in `migrationProgress`. A second start is refused while a run is active; a stalled run is resumed, for the orphan sweep within about two hours by an hourly job. A state row that cannot be read is logged and replaced by a fresh run.
- The orphan sweep first re-indexes every draft, Overflow note and history node into `blobRefs`, indexing each node's rebuilt text around its change. Only then does it delete files with no index row.
- A document whose history cannot be indexed is skipped, and the rest of the sweep goes on. The run keeps every file stored before that document's last history node, whoever owns the file, because one account can paste another account's file address. Newer files are safe to delete: a file has no address before it is stored, and a stored node's text never changes. The run's row in `migrationProgress` keeps the number of `skipped` documents and the `keepUntil` time.
- If a document's current text cannot be indexed, or a write during the run marks it incomplete, the run deletes nothing. The row has no server time for its last text change, because an Overflow save does not set one.
- Every write path updates the index in the same transaction, so a reference added during the run protects its file. A mutation that writes a history node indexes the node's own text around the change (`nodeReferences.indexNode`, which shares `nodeTokens` with the sweep). It uses the text the caller sent when that text holds the patch's insertion at its position. A deletion inserts nothing, so the text cannot be checked that way; the node is then replayed from the nearest snapshot, as is any node whose text does not agree. If it cannot, or if the node is the late parent of nodes already stored, it marks an open orphan sweep incomplete.
- Token extraction reads the text as written and again with JSON and Markdown backslash escapes, HTML character references and percent codes decoded, up to four times. An extra token keeps a file; a missed one deletes it.
- The memory the orphan sweep holds for history text does not depend on the shape of the history. It keeps at most 8 MiB of recent node texts and rebuilds any other parent from its nearest snapshot. Tokens are copied out of the text they came from, because V8 keeps a whole string alive for a slice of it.
- An action that runs out of memory or time cannot record that it failed, so each attempt at a document is counted before it starts. After two attempts that never finished, the document is logged and skipped, and the rest of the deployment is still indexed.
- Every client write of a history node is refused with `invalid_argument` if its patch cannot be parsed. An empty patch is accepted by `docNodes.append` only with a snapshot. A stored node with a snapshot never needs its patch, so a bad one there does not stop the sweep.
- A client that was offline can write a node whose parent retention has already deleted. Without its own text such a node could never be rebuilt, and every sweep would keep all files older than it. `documents.commitEdit` receives the full text, so it stores that text as the node's snapshot. `docNodes.append` does not, so it refuses the node with `unknown_node`, and the client keeps its copy.
- The web History lists a node whose parent is gone as a root of its own, and shows the text the server stored with it. A node stored without that text, before the server did this, is listed too. Its text cannot be rebuilt, so a preview or Compare shows none, and a click or a restore shows a notice and leaves the draft alone (`readText`).
- When the head itself has no text that can be read, the web shows `documents.markdown` as a saved draft on that head. The first edit stores that draft as a node with its full text, and then the edit. After the writer discards a refused write there, the window sends only the text on the screen, because the server's text can be what was refused. The server keeps its own text in the history (ADR-19, decision 9). It can do so only if `markdownHeadNodeId` names the head. If not, the window sends the server's text as a version first, and then the text on the screen. A window that is already open follows such a head only if `markdownHeadNodeId` names it. If not, its screen does not change. Unsent text that was written on such a node comes back on the screen or goes to History with its full text. Undo on such a head, with nothing typed, shows the notice and saves nothing.
- A node on a parent whose text is not known always holds its own full text and an empty patch. No patch is computed against text that is not known (`GroupingController`).
- The web opens a document only when its loaded history holds the head. Until then the pane shows its loading state, nothing is stored, and unsent text stays in the browser's storage. The document and its history usually arrive in one answer, so this adds no wait. The head can be missing when the history has just grown and a new part of it still loads. When every part has loaded to its end and the head is still missing 3 seconds later, its row is gone. It then opens as a head that cannot be read. The time starts again when the head changes or a part loads again (`useHistoryNodes`).
- The server checks only that a node's parent is stored, not that the parent's text can be rebuilt. The full check would read the way up on every commit.
- A node cannot be its own parent: `documents.commitEdit` and `docNodes.append` refuse it. The server does not look for longer loops, because no Recto client can write one. Code that walks up the history stops at a node it already passed (`pathUp`).
- Retention moves on to the next draft before it reads this one. A draft whose versions or branches cannot be read is logged and skipped, and the sweep continues.
- Retention deletes deepest-first. Each batch re-reads the head, versions and open branches, and stops at a node that has gained a child (`docNodes.by_document_parent`). A batch ends when the transaction's remaining read bytes are needed for the deletes, because a delete reads its row again.

### Consequences

- The orphan sweep does not trust that the backfill migrations have run; it rebuilds what it relies on each day, at the cost of reading the corpus daily, as before.
- Comment bodies are plain text in every view and are not indexed. A stored-file URL that exists only in a comment does not keep the file.
- A file is kept, not deleted, whenever a source cannot be indexed, so one unreadable history row keeps every file older than its document's last node until it is fixed (the log names the document). If that document is still being written to, few files or none are deleted. This includes a node that was stored without a snapshot before missing parents were handled, and one whose chain to the nearest snapshot is longer than 10,000 nodes.
- Rebuilding is slow for one shape of history. In a draft of about 940 KB with five or more branches written in turn, the 8 MiB cache misses on almost every node, and with up to 20,000 nodes the document may use up both of its attempts. The run then keeps every file older than its last node. A depth-first walk would avoid this and was not worth its complexity.
- A `commitEdit` costs two more index queries. A `commitEdit` that only deletes, and a `docNodes.append` without a snapshot, also read back to the nearest snapshot, at most 50 nodes at the normal cadence.

---

## Cross-reference map

| This ADR | Locks / supports | Primary sibling files |
|----------|------------------|------------------------|
| ADR-01 | D1, D2 | [`02-architecture.md`](./02-architecture.md), [`03-data-model.md`](./03-data-model.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md) |
| ADR-02 | D2 | [`04-editor-modes.md`](./04-editor-modes.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md) |
| ADR-03 | D3 | [`04-editor-modes.md`](./04-editor-modes.md), [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`07-undo-tree.md`](./07-undo-tree.md) |
| ADR-04 | D4 | [`04-editor-modes.md`](./04-editor-modes.md), [`13-keyboard-commands.md`](./13-keyboard-commands.md), [`07-undo-tree.md`](./07-undo-tree.md) |
| ADR-05 | D10 | [`10-sync-persistence.md`](./10-sync-persistence.md), [`02-architecture.md`](./02-architecture.md) |
| ADR-06 | D10 | [`07-undo-tree.md`](./07-undo-tree.md), [`10-sync-persistence.md`](./10-sync-persistence.md) |
| ADR-07 | D10, D11 | [`10-sync-persistence.md`](./10-sync-persistence.md), [`03-data-model.md`](./03-data-model.md) |
| ADR-08 | D8 | [`07-undo-tree.md`](./07-undo-tree.md), [`03-data-model.md`](./03-data-model.md) |
| ADR-09 | D8, D9 | [`07-undo-tree.md`](./07-undo-tree.md), [`08-version-control.md`](./08-version-control.md) |
| ADR-10 | D8, D10 | [`07-undo-tree.md`](./07-undo-tree.md), [`03-data-model.md`](./03-data-model.md), [`10-sync-persistence.md`](./10-sync-persistence.md) |
| ADR-11 | D12, D14 | [`02-architecture.md`](./02-architecture.md), [`03-data-model.md`](./03-data-model.md), [`10-sync-persistence.md`](./10-sync-persistence.md) |
| ADR-12 | D13 (dark-only clause superseded by ADR-20) | [`12-design-system.md`](./12-design-system.md), [`13-keyboard-commands.md`](./13-keyboard-commands.md) |
| ADR-13 | — | [`11-clipboard-export.md`](./11-clipboard-export.md), [`06-markdown-dialect.md`](./06-markdown-dialect.md) |
| ADR-14 | — | [`11-clipboard-export.md`](./11-clipboard-export.md), [`12-design-system.md`](./12-design-system.md) |
| ADR-15 | D6 | [`05-lossless-bridge.md`](./05-lossless-bridge.md), [`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md) |
| ADR-16 | D8 | [`07-undo-tree.md`](./07-undo-tree.md), [`10-sync-persistence.md`](./10-sync-persistence.md), [`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md) |
| ADR-19 | D8, D10 | [`07-undo-tree.md`](./07-undo-tree.md), [`10-sync-persistence.md`](./10-sync-persistence.md), [`03-data-model.md`](./03-data-model.md) |
| ADR-20 | Reverses D13; locks D-N5 | [`12-design-system.md`](./12-design-system.md), [`../../packages/design-tokens/tokens.json`](../../packages/design-tokens/tokens.json) |
| ADR-30 | — | [`03-data-model.md`](./03-data-model.md) |
| ADR-33 | D8, D10 | [`03-data-model.md`](./03-data-model.md), [`../../apple/Packages/NATIVE_CORE.md`](../../apple/Packages/NATIVE_CORE.md) |
| ADR-41 | D8, D10, D11 | [`10-sync-persistence.md`](./10-sync-persistence.md), [`07-undo-tree.md`](./07-undo-tree.md) |
| ADR-42 | — | [`03-data-model.md`](./03-data-model.md), [`07-undo-tree.md`](./07-undo-tree.md) |
| ADR-43 | D1, D2, D11 | [`06-markdown-dialect.md`](./06-markdown-dialect.md), [`10-sync-persistence.md`](./10-sync-persistence.md) |
| ADR-45 | D8, D10, D11 | [`../../apple/Packages/NATIVE_CORE.md`](../../apple/Packages/NATIVE_CORE.md), [`07-undo-tree.md`](./07-undo-tree.md), [`10-sync-persistence.md`](./10-sync-persistence.md) |
| ADR-46 | D8, D11, D15 | [`10-sync-persistence.md`](./10-sync-persistence.md), [`07-undo-tree.md`](./07-undo-tree.md) |
| ADR-47 | D3, D4, D5, D11 | [`02-architecture.md`](./02-architecture.md), [`04-editor-modes.md`](./04-editor-modes.md) |
| ADR-48 | — | [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md), [`../../plans/026-writing-alternatives-and-lab.md`](../../plans/026-writing-alternatives-and-lab.md) |
| ADR-49 | — | [`03-data-model.md`](./03-data-model.md) |
| ADR-53 | — | [`03-data-model.md`](./03-data-model.md) |
| ADR-54 | D8, D10, D11 | [`10-sync-persistence.md`](./10-sync-persistence.md), [`07-undo-tree.md`](./07-undo-tree.md) |

---

## ADR-15 — Phase 0 Spike A: live two-mode bridge **confirmed**

**Status:** Accepted (Phase 0 decision gate A, 2026-06-15). Locks **D6** — same document in two simultaneously-editable modes.

### Context

[`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md) required a throwaway spike proving that Milkdown (rich) and CodeMirror 6 (raw) can edit one remark MDAST bus live, losslessly, without cursor jumps or feedback loops — or select the §12 fallback in [`05-lossless-bridge.md`](./05-lossless-bridge.md).

### Decision

**The production bridge approach ships.** The §12 fallback (switch-on-mode only; same doc not live in two editable modes) is **not** selected.

Measured spike parameters:

| Parameter | Value |
|-----------|-------|
| Throttle window | **50 ms** (trailing + leading; swept 30–60 ms — 50 ms felt seamless in harness) |
| `recreateTransform` package | **`@fellow/prosemirror-recreate-transform@1.2.3`** (current). Phase 0 originally pinned `@manuscripts/prosemirror-recreate-steps@0.1.4` — see migration note below; the `recreateTransform(startDoc, endDoc, opts)` API is identical across both. |
| Rich→raw p50 latency | **< 16 ms** (stringify + prefix/suffix diff + one CM transaction) |
| Raw→rich p50 latency | **< 16 ms** (reparse + `recreateTransform` + one PM transaction) |
| Steady-state no-op | **`next === prev` / `curDoc.eq(nextDoc)` short-circuits fire** — zero transactions when converged |
| Feedback loop | **One `bumpVersion` per human edit; zero echoes** (origin tag + applying guard + version counter) |
| No-drift | **30+ alternating edit cycles** — canonical Markdown byte-identical to `normalize(stringify(parse(...)))` |
| Cursor stability | **Caret preserved** when edit is after caret (rich→raw); **mapped forward** when insert precedes caret (raw→rich) |

### Alternatives rejected

- **§12 fallback (switch-on-mode only).** Rejected — spike latency and cursor behaviour meet the snappy contract; no measured need to relax D6.

### Rationale

Frozen `CANONICAL_STRINGIFY`, minimal text diff (rich→raw), and `recreateTransform` steps (raw→rich) with three overlapping feedback guards produce sub-frame propagation and idle steady state. The heavier raw→rich path remains acceptable at 50 ms throttle.

### Consequences

- Phase 2–3 build the full live bridge from [`05-lossless-bridge.md`](./05-lossless-bridge.md) using these pinned versions.
- Spike harness lives in `spikes/bridge/` (quarantined throwaway); production code lands in Phase 2.

### Migration note — `recreateTransform` package (2026-06)

The original Phase 0 pin, `@manuscripts/prosemirror-recreate-steps@0.1.4`, has been **migrated to `@fellow/prosemirror-recreate-transform@1.2.3`**. The `@manuscripts` package descends from the original `prosemirror-recreate-steps`, which has been unmaintained since 2019; `@fellow` is the healthiest available fork of that lineage. It is itself dormant, but it is the best-maintained option and was parity-verified against the spike behaviour (the `recreateTransform(startDoc, endDoc, opts)` API is byte-for-byte compatible — same options `complexSteps` / `wordDiffs` / `simplifyDiffs`, same step output). The decision to ship the live bridge stands; only the underlying package changed. Current import sites: `lib/bridge/raw-to-rich.ts`, `spikes/bridge/src/bridge/raw-to-rich.ts`.

### References

- Spike code: `spikes/bridge/` · Tests: `spikes/bridge/tests/`
- [`05-lossless-bridge.md`](./05-lossless-bridge.md) · [`06-markdown-dialect.md`](./06-markdown-dialect.md)

---

## ADR-16 — Phase 0 Spike B: cloud undo-tree DAG **confirmed**

**Status:** Accepted (Phase 0 decision gate B, 2026-06-15). Locks **D8** cloud-persisted append-only undo tree.

### Context

[`../plan/phase-0-spikes.md`](../plan/phase-0-spikes.md) required proving union-merge of `docNodes`, LWW `documents.currentNodeId`, materialization from nearest snapshot, and stub additive restore — or select the retention/depth fallback in [`07-undo-tree.md`](./07-undo-tree.md) §8.

### Decision

**The production undo-tree approach ships.** Retention/depth fallback is **not** selected at this time.

Measured spike parameters:

| Parameter | Value |
|-----------|-------|
| Snapshot cadence (spike) | **Every 5 nodes** along a branch (`SNAPSHOT_EVERY_N = 5`) |
| Patch format (spike) | JSON `{ from, to, insert }` — contiguous text delta vs parent's materialized Markdown |
| Union-merge | **Two divergent clients** (`n2 → a3 → a4` vs `n2 → b3`) — server holds **UNION**, zero conflict, both branches coexist |
| Pointer reconciliation | **`documents.currentNodeId` LWW by `updatedAt`** — behind client loses pointer write, **loses no history** |
| Materialization | **`materialize(node)`** replays from nearest `snapshot`; arbitrary branch nodes reproduce exact state |
| Stub restore | **Fork-forward** — appends new node, pre-restore branch remains reachable |
| Storage | **Delta patches ≪ 1 KiB**; history in separate rows; single values well under Convex ~1 MiB ceiling |

### Alternatives rejected

- **Retention/depth cap fallback (§8).** Not needed yet — growth is row-scattered and patches are tiny. Retention policy noted for Phase 4; not blocking.

### Rationale

Append-only immutable `docNodes` union-merge by construction (distinct ULIDs, no row conflicts). Only the pointer is mutable and LWW is acceptable for single-user sequential editing per [ADR-07](#adr-07--sync-is-a-convex-debounced-last-write-wins-snapshot-of-the-canonical-markdown-string).

### Consequences

- Phase 1 commits full schema validators from [`03-data-model.md`](./03-data-model.md); Phase 4 builds visualizer UI.
- Throwaway Convex functions in `convex/` exercise the canon field names; replace with production wiring in Phase 1.
- Spike tests: `spikes/undo-tree/tests/` + `convex.bun.test.ts` (convex-test).

### References

- [`07-undo-tree.md`](./07-undo-tree.md) · [`10-sync-persistence.md`](./10-sync-persistence.md) · [`03-data-model.md`](./03-data-model.md)

---

## ADR-17 — Phase 1 foundation deviations (reconcile in Phase 3–4)

**Status:** Accepted (temporary). Recorded per Plan Definition of Done item 5.

### Context

Phase 1 ships the production app skeleton before `docNodes`, `versions`, `workspaces`, and multi-document UI exist ([`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md)).

### Deviations

1. **`documents.create` does not insert a root `docNodes` row.** It sets `currentNodeId` to a `crypto.randomUUID()` placeholder; Phase 4 replaces this with a real root node in one transaction.
2. **`documents.remove` is deferred** until Phase 4 (cascade depends on `docNodes` / `versions`).
3. **Single-document UX** — no document switcher; the studio opens the most recent document or empty state until Phase 3.
4. **`documents.userId` is stored as `v.string()`** referencing Better Auth user ids from the component adapter (not `v.id("users")` in the app schema until the users table is co-located).

### Consequences

- Phase 4 must migrate placeholder `currentNodeId` values when introducing the undo-tree.
- History safety net (`docNodes.append`) is unavailable in Phase 1; local draft buffer + debounced `updateMarkdown` satisfy "never lose a word" for a single pane.

### References

- [`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md) · [`03-data-model.md`](./03-data-model.md)

---

## ADR-18 — shadcn/ui is the component system; compose, don't reinvent

**Status:** Accepted. Supports **D13**, design principle **P3** (premium/bespoke, not stock defaults).

### Context

Recto needs accessible UI primitives (buttons, inputs, dialogs, alerts) without building a bespoke component library from scratch. The blueprint already names shadcn + OKLCH tokens ([ADR-12](#adr-12--ui-is-tailwind-v4--shadcn-primitives--oklch-dark-only)), but did not state the **composition rule** for custom UI.

### Decision

**All UI components use [shadcn/ui](https://ui.shadcn.com/)** as the component system:

1. **Install primitives from shadcn** into [`components/ui/`](../../components/ui/) via `bunx shadcn add <component>`.
2. **Restyle via Recto OKLCH tokens** — map shadcn CSS variables (`--background`, `--primary`, etc.) to the canonical tokens in [`12-design-system.md`](./12-design-system.md) §2.1; never ship stock shadcn defaults in either appearance.
3. **Compose custom UI from shadcn building blocks** — if a needed element has no shadcn component, build it by composing existing primitives (e.g. `Card` + `Alert` + `Button`), not raw HTML with ad-hoc styles.
4. **No parallel component libraries** — no MUI, Radix direct imports in app code (shadcn wraps Radix/Base UI), no one-off styled `<button>`/`<input>` in feature code.

Configuration: [`components.json`](../../components.json) (style: `base-nova`, `@/components/ui` alias).

### Alternatives rejected

- **Hand-rolled components only.** Rejected — duplicates accessibility and interaction work shadcn already solves.
- **Stock shadcn defaults un-themed.** Rejected — violates P3; tokens must be mapped to Recto OKLCH (in both appearances since ADR-20).
- **Multiple UI libraries.** Rejected — inconsistent patterns and bundle weight.

### Consequences

- New UI work starts with `bunx shadcn add …` then token mapping in `app/globals.css`.
- Feature components live in [`components/`](../../components/); primitives stay in `components/ui/`.
- Phase 5 bespoke pass tunes tokens and typography, not the component sourcing strategy.

### References

- [`12-design-system.md`](./12-design-system.md) §6 · [`../plan/phase-1-foundation.md`](../plan/phase-1-foundation.md) G1.3

---

## ADR-19 — one edit is one transaction: `documents.commitEdit`

**Status:** Accepted (2026-08-28). Supports **D8** (branching undo tree), **D10** (LWW pointer, no CRDT), and plan 023's offline outbox for the native clients.

### Context

An edit used to reach Convex as three independent writes:

| Write | Trigger | Debounce |
|-------|---------|----------|
| `docNodes.append` | every grouping commit | none (fire-and-forget) |
| `documents.updateCurrentNodeId` | every grouping commit | 1200 ms |
| `documents.updateMarkdown` | every editor change | 500 ms (5 s maxWait) |

Nothing ordered them. Between the node landing and the pointer landing, the
server sat in a state no client had ever intended — the node present, the head
still on its parent — and `updateMarkdown` could advance `documents.updatedAt`
in that window without touching `currentNodeId`. A client watching its own
reactive `documents.get` then saw a stale pointer wearing a fresh timestamp,
read it as another device's move, and rolled its own pointer backwards onto an
ancestor. The next undo went a level too far, usually to the empty root; the
editor blanked and autosync flushed `""` (plan 022).

The native apps make this worse, not better: an offline outbox replays commits
after a reconnect, so partial application and retried writes stop being edge
cases.

### Decision

**One edit is one mutation.** `documents.commitEdit` writes the `docNodes` row,
`currentNodeId`, `markdown`, `wordCount` and `updatedAt` in a single Convex
transaction:

```ts
commitEdit({ documentId, node, markdown, wordCount, expectedHeadNodeId, clientMutationId })
  -> { committed: true, headNodeId, updatedAt }
   | { committed: false, diverged: true, remoteHeadNodeId }
```

1. **The node row always lands**, head check or not. The DAG is append-only and
   ULID-keyed, so a node is never in conflict — only the pointer is contended,
   and dropping the row would lose the writer's text.
2. **`expectedHeadNodeId`** is the parent the caller committed onto. If the
   document head has moved, the pointer and markdown are left untouched and the
   caller is told the remote head. LWW is preserved but is now *explicit* rather
   than an accident of write ordering.
3. **Retries are idempotent** two ways: the same `clientMutationId` replays the
   stored answer (`documents.lastCommit`), and a commit whose node is already
   the head returns success rather than a spurious divergence. This obliges the
   caller to be **strictly sequential**: retry a commit until it is
   acknowledged before sending the next one. `lastCommit` holds a single
   mutation id, so an outbox that pipelines commits and later replays an older
   one — node landed, head since advanced — is told `diverged` instead of
   replaying its original answer. Widening that means a per-document log of
   recent mutation ids; nothing needs it yet, and the native outbox (N4) is
   sequential by design.
4. **Clients never adopt a server pointer that predates their own unpublished
   move** (`decideServerPointer` in `lib/history/use-document-history.ts`).
   The transaction removes the intermediate state; this guard covers the
   remaining in-flight and not-yet-echoed windows.

   Observations are ordered by **`documents.pointerRevision`**, a monotonic
   counter every pointer write bumps — not by `updatedAt`. Two writes can share
   a millisecond, and a markdown-only write advances `updatedAt` without moving
   the pointer at all, which is exactly what made a stale pointer look fresh.

6. **Projection is one operation, owned by the history hook.** Adopting a remote
   pointer moves the editor text, the grouping controller and the pointer
   together (`reconcileRemote`), because it used to move the pointer while the
   editor kept showing the old text and the sync hook re-seeded on a separate
   path. `use-document-sync` calls into it instead of seeding, and does not mark
   a server revision handled until the projection has actually happened.

7. **Reconciliation is gated on idleness, not focus.** In vim and full-screen the
   editor never gives up DOM focus, so a focus-gated adoption would never fire.
   Remote state is projected when the grouping controller holds no uncommitted
   draft and the editor has been quiet for 2s; a blur is an extra trigger, not
   the condition. A discard of a refused write counts as quiet when the screen
   shows the head's text, so a draft ahead of the head shows before the next
   edit can replace it. The caret is restored by clamped offset and the writer is told
   ("Updated from another window or device") — state changing under them silently is worse
   than the interruption. When only `updatedAt` moved and the text on screen is
   already that text, nothing is loaded again and there is no notice.

8. **A draft with words to save is only retired when something replaces it.** An
   autosave with no known head does not flush at all (there is nothing to compare
   against), and a rejected `headMoved` write leaves such a draft dirty.
   Discarding local text before something has replaced it is the one outcome
   worse than a stale save. An edit that was taken back has no words to save, so
   both cases retire it. If they did not, the window would wait for good and
   never show the other window's text.

5. **`documents.updateMarkdown` takes an optional `expectedHeadNodeId`.** It
   stays as the sub-node draft saver (it persists text between node commits and
   derives the title), but its stale-`updatedAt` retry loop would otherwise
   republish one device's draft on top of whichever branch won a divergence,
   leaving `documents.markdown` detached from `documents.currentNodeId`. When
   the head has moved it returns `{stale: true, headMoved: true}` and writes
   nothing; the client stops retrying and lets pointer adoption re-seed. The
   argument is optional so a client deployed before this ADR keeps working.

9. **A write can say which text its client has seen.** `commitEdit`,
   `updateCurrentNodeId` and `updateMarkdown` take an optional `textSeenAt`: the
   server time of the last text the client has seen or written. If the write is
   accepted and replaces a newer draft on the same head, the same transaction
   stores that draft as a node under the head. The node has the origin `server`,
   because the server made it, and it is not a suggestion, so the owner can go
   to it from History. It never becomes the head by itself, and redo never goes
   to it (`isKeptDraft`). Its `createdAt` is the time when that text was saved.
   A rename moves `updatedAt` but not the text, so it writes the time of the last
   text save to `documents.lastRename`, and does not make old text look unseen.
   Retention counts its 30 days from the time when the row was stored, so an old
   draft is not deleted soon after it was kept. A client cannot store a node
   with the origin `server`: `ownerOrigin` changes it. A draft that no patch can
   hold is stored as a snapshot. A client that sends no `textSeenAt` gets the
   old behaviour, and a write that replaces nothing unseen reads no history.
   The web sends it only with what it commits at "Discard and keep my text",
   with the value 0, because that can replace text that the window never showed.

`documents.updateCurrentNodeId` stays for pointer-only moves — undo, redo,
branch switch — which create no node.

Size limits are measured in **UTF-8 bytes**, and a `docNodes` row is measured as
patch + snapshot together: Convex counts encoded bytes for the whole document,
so `"漢".repeat(400_000)` is 400k characters and 1.2 MB.

### Deployment window

For as long as a tab loaded from the previous deploy stays open, that tab sends
no `expectedHeadNodeId` and still moves the pointer through last-write-wins
`updateCurrentNodeId`. It can therefore still write markdown under a head
another device has moved on from — the exact case the compare-and-set exists to
stop. The guard cannot be enforced until every client sends the argument, and
making the argument required would break those tabs outright.

What makes that window survivable is **provenance**, not the guard.
`documents.markdownHeadNodeId` records which head the stored markdown was
written against; a headless legacy save CLEARS it. So other devices can tell the
two cases apart:

| `markdownHeadNodeId` | What the reader may do |
|---|---|
| equals the head, `updatedAt` newer than the reader's baseline | trust it: a draft saved ahead of the last node, project it and let the writer's next edit turn it into a child node |
| absent (legacy headless save) or naming a different head | distrust it: project `materialize(head)` instead and never promote that text into the DAG |

Without the stamp, a projection could take text a legacy tab left under someone
else's branch and commit it as a child of the current head — inventing history
that never happened. With it, the worst a legacy tab can do is leave
`documents.markdown` temporarily describing a head it does not belong to, which
the next projection overwrites and which the `docNodes` DAG never reflects.

Once the new client has been deployed for a week, `updateMarkdown` should reject
headless saves outright. That is a follow-up, deliberately not in this change.

### Alternatives rejected

- **Keep three writes, order them client-side.** Rejected — ordering promises
  across three fire-and-forget calls is exactly what failed, and it gives the
  native outbox nothing to retry against.
- **Adopt the server pointer only if it is not an ancestor of the local one.**
  Clock-free and tempting, but it silently breaks cross-device undo: a genuine
  remote undo moves the pointer to an ancestor and would be ignored forever.
- **Version the pointer with a Lamport counter.** More machinery than the
  problem needs; `expectedHeadNodeId` already names the causal predecessor.

### Consequences

- One mutation per commit instead of two, and the pointer is no longer debounced
  — a commit is already a ~500 ms grouping boundary, so this removes writes
  rather than adding them.
- `documents.lastCommit` is an additive optional field; rows written before this
  ADR have none and take the normal path.
- The native offline outbox has a single call to replay, with a defined answer
  for "someone else moved the head while I was away".
- A client that decides to adopt a remote pointer may not be able to apply it
  yet — the writer is mid-sentence, or the node has not synced. It must QUEUE
  it and reconcile at the next safe moment (blur, or a commit coming back
  diverged). Dropping it was survivable before; with the head check it is not,
  because a focused writer would then diverge on every commit with no way back.
- A device that loses a head divergence stands down from autosave entirely
  until the projection lands: its editor still holds ITS text, so passing the
  compare-and-set would write that text under the winner's branch. The head the
  autosave compares against is therefore tied to what the editor and controller
  actually hold, and only a completed projection moves it.
- A projection prefers `documents.markdown` over `materialize(head)` when the
  two differ at the same head. That difference IS another device's autosaved
  draft, sitting ahead of its last node and existing nowhere else; projecting
  the node's text would erase it. The grouping controller stays on the node, so
  the writer's next keystroke turns that draft into an ordinary child node.
- A projection may also fire when the pointer has NOT moved: another device
  saving a newer trusted draft against the same head is a change this device
  must show. Treating an unchanged pointer as "nothing to do" left the writer
  looking at stale text with no event that would ever correct it.
- Rescued remote text is held as an OPEN grouping draft, not as silent editor
  content. Every path that leaves the state — undo, branch switch, version tag,
  mode switch — flushes first, so the draft becomes a real node instead of being
  discarded by the navigation that follows.
- No timer turns held remote text into a node. The device that wrote it may still
  be typing: a node made here moves the head under it, the server refuses its
  next commit, and its screen goes back to the older text. Only an edit, or a
  command here that needs a node, commits it; opening or picking a pane does not.
- **Words typed in a window stay in that window when another device moves the
  head.** When the server refused a commit that holds typed text, the projection
  joins three texts (`lib/history/join-typed.ts`): the last text this device and
  the server both had, the text of the new head, and the text on screen. Changes
  in different places both stay. At one place, both stay only when that is
  certainly safe: both sides only added text, each addition goes in whole and
  unchanged, the other device's first, and they are either plain words on one
  line between whole words, or whole paragraphs of plain text. The result is
  parsed again: its blocks must be the blocks of both sides, in canonical
  Markdown. An addition that starts with the whole other addition stays once. In
  all other cases, such as two list items, table rows, words in code, HTML or
  frontmatter, an addition of only spaces or line breaks, or additions that
  start or end with the same word, the text on screen stays whole, the other
  text is in History, and a notice says so. The same is true when the shared
  text is gone.
  Any later text from another window or device can take words of this window off
  the screen. The notice then also says that they are in History
  (`lib/history/own-words.ts`). Words that only moved do not count, nor do list
  markers and the line under a heading. Text that an undo, a choice in History or
  a restore put on the screen does not count either. A missed notice is
  acceptable, a false one is not. Two limits are known. When the
  other window moves words of this window and later deletes them, no notice says
  so. When one update has more than 1,000 changes, the diff gives up, and the
  notice can be wrong.
  The join reads long texts piece by piece, and equal pieces once
  (`lib/markdown/pieces.ts`). A piece ends at a blank line with a letter after it.
  That closes every block but the header, a code fence and HTML with no end, so a
  piece that ends in one of these takes in the text after it. Two kinds of text
  are read whole: one with `]:`, because a definition can change any block, and
  one whose first `---` has no second, because the parser then reads no list or
  quote in it. The blocks and the canonical text are the same as for the whole
  text, byte for byte.
  The join never builds text from pieces of the two additions; that broke
  tables, code and emoji. The joined text goes out as an ordinary child of the
  new head, and the draft copy in the browser holds it until the server has it.
  Editors show the change around the caret (`takeChanges`), because canonical
  Markdown has no space or empty paragraph at the end, and the next word would
  join the last one. A refused undo, redo, branch switch or version restore with
  no typing after it still adopts the other head. A reload before the join
  follows ADR-41: the words are in History, with a notice.
- A surface that cannot hold text (the preview lens, whose `seed` is a no-op)
  must DEFER a projection rather than complete one. Advancing the pointer
  against it would leave the tree asserting a projection no editor received.
- **First open goes through the same rule.** The sync hook reads
  stored drafts but seeds nothing: it has no DAG, so it cannot tell a
  trustworthy draft from a legacy body, or place a stored draft (ADR-41).
  Hydration decides, once, with the tree in hand — local input,
  then a stamped same-head draft as an OPEN grouping draft, then the head's
  materialization. Skipping this let an unstamped body sit in the editor over a
  controller rooted at the materialization, so the next edit committed it as a
  child of a head it never belonged to.
- **"What the editor shows" is not the compare-and-set token.** The CAS token
  advances when a remote update is DEFERRED, so a later save can still land.
  Reading it as the projection baseline made a deferred update look
  already-seen, and the retry then projected the node text over the draft it
  had been deferring. They are separate refs.
- Deferred: same-head last-writer-wins between two devices' drafts. Two writers
  typing past the same node still overwrite each other's `documents.markdown`;
  that wants a per-device draft model, not a bigger guard here.
- Deferred: a bounded reconciliation-failure state with a "keep local branch"
  recovery, for a client that can never project (no writable lens for a long
  period, or a node that never syncs). Today it retries indefinitely and holds
  autosave; that is safe but silent. Worth doing once legacy clients age out.
- Deferred: a pending-conflict indicator. A writer whose autosave has stood
  down currently sees only the "unsynced" status. Their text is safe and the
  projection recovers it, but they are not told why saving paused.
- Deferred: pre-hydration keystrokes that `use-document-sync`'s seed overwrites
  are still lost (the pre-existing early-input papercut). The undo tree stays
  consistent with the editor — nothing is committed that the writer cannot see
  — but the honest fix is for the seed to stand down once local input exists.
- Deferred: `commitEdit` does not yet verify that `applyPatch(head, node.patch)`
  equals the submitted `markdown`. It cannot while `updateMarkdown` may leave
  `documents.markdown` ahead of `currentNodeId`'s materialization. Once the web
  is fully off `updateMarkdown`, that check makes the server authoritative over
  DAG integrity.

### References

- [`07-undo-tree.md`](./07-undo-tree.md) §5.1, §7 · [`10-sync-persistence.md`](./10-sync-persistence.md) · [`03-data-model.md`](./03-data-model.md)
- [`../../plans/022-undo-pointer-race.md`](../../plans/022-undo-pointer-race.md) · [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md) §4.1
- [ADR-10](#adr-10--cloud-persisted-undo-tree-is-tractable-because-docnodes-are-append-onlyimmutable) — the append-only DAG and LWW pointer this makes explicit.

---

## ADR-20 — Light theme: Paper palette + appearance setting, reverses D13

**Status:** Accepted (2026-08-28). **Reverses D13** ("Dark only. No light theme") and supersedes the dark-only clause of [ADR-12](#adr-12--ui-is-tailwind-v4--shadcn-primitives--oklch-dark-only). Locks **D-N5** of [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md).

### Context

D13 was taken when Recto was a web app with one designed surface. Plan 023 takes Recto native to macOS, iPadOS and iPhone, where the appearance is a system-level axis: Apple apps are expected to follow Light/Dark, the asset catalog is built around the pair, and an app that ignores it reads as a port rather than a Mac app. The same plan also moves the palette to a shared token source consumed by both web and native ([`../../plans/023-native-apple-apps-design.md`](../../plans/023-native-apple-apps-design.md) §5), so the appearance decision has to be taken once, for both.

The web side had also accumulated the cost of the assumption: a hard-coded `className="dark"` on `<html>`, hairline shadows authored as pure black, and a `prefers-color-scheme` that was deliberately ignored.

### Decision

Recto ships **two designed palettes as a launch pair**:

- **Twilight** — the existing dark palette, values unchanged.
- **Paper** — a new light palette: a warm near-white canvas (hue 85) under hue-285 ink, the same structure and the same accent hue as Twilight, with lightness inverted and the semantic colours darkened until they measure AA on paper.

An **appearance** setting (`system` · `light` · `dark`, default `system`) is device-local, sits beside the palette picker in the status bar and in the command palette, and resolves to a `dark` class on `<html>` written by a blocking script before the first paint. Aurora, Dawn and Moonlit remain **dark-only** and are offered only while the appearance resolves to dark; they get designed light twins later, or not at all.

Both palettes come from one source, [`packages/design-tokens/tokens.json`](../../packages/design-tokens/tokens.json), built with Style Dictionary into the CSS custom properties `app/globals.css` imports, an `Colors.xcassets` catalog, `RectoTokens.swift`, and an sRGB hex table for widgets that cannot parse OKLCH (Clerk). Contrast is asserted numerically in `packages/design-tokens/tokens.test.ts` for both appearances; a staleness test fails if the committed outputs drift from the JSON.

### Alternatives rejected

- **Keep D13 on the web, ship light only on native.** Rejected — two palettes and two design systems, and the token package exists precisely so there is one. The web is where the palette is authored and reviewed.
- **Invert Twilight algorithmically.** Rejected — an inverted dark palette reads grey and dirty on paper: black shadows become smudges, the accent loses its glow role, and the semantics fall below AA. Paper is authored, not computed.
- **Light twins for all four palettes.** Rejected for launch — one designed light palette beats four undesigned ones (plan 023 orchestration §0).
- **`next-themes`.** Rejected — it keeps the appearance under its own storage key and React context, so the preference would live in a second store beside `recto:studio-settings`. What it adds over that cost is the eight-line blocking script in [`../../lib/studio/appearance.ts`](../../lib/studio/appearance.ts).

### Consequences

- `app/layout.tsx` no longer forces `dark`; it injects the appearance script and `suppressHydrationWarning`.
- Anything authored as "dark-only" is now a token: panel and toolbar shadows (`--elevation-*`), the reduced-transparency scrim (`--scrim-opaque`), and the film grain's blend mode and opacity (`--grain-*`), which is `multiply` on paper because `soft-light` is invisible at 0.99 L.
- A new token, `--color-on-accent`, carries text on an accent fill, authored **per palette**: light ink over the mid-lightness `accent-muted` fill measures 2.36–3.15:1 across the four dark palettes, so each one uses its own canvas colour (5.02–6.96:1) and Paper uses near-white (7.92:1). shadcn's `--primary-foreground` / `--accent-foreground` / `--sidebar-primary-foreground` map to it.
- Clerk's widgets follow the resolved appearance from the generated hex table; the stale coral palette is gone.
- Every future palette change goes through `tokens.json` + `bun run tokens:build`, never by editing `globals.css`.
- The design system's P4 ("dark only") is retired; §2.5 contrast targets now apply to both appearances.

### References

- [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md) §5, D-N5 · [`../../plans/023-native-apple-apps-design.md`](../../plans/023-native-apple-apps-design.md) §2, §5 · [`12-design-system.md`](./12-design-system.md) §2 · [`packages/design-tokens/`](../../packages/design-tokens/)
- [Style Dictionary](https://styledictionary.com/) · [Apple HIG — Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode) · [WCAG 2.2 SC 1.4.3 / 1.4.11](https://www.w3.org/TR/WCAG22/)


---

## ADR-21 — Settings and workspaces on Convex; account deletion

**Status:** Accepted (2026-08-28). Implements plan 023 §4.1 items 2–6; supports **D-N2** (native owns data) and **D-N4** (additive backend before the native beta). Required by App Store guideline **5.1.1(v)**.

### Context

Three things the web could get away with as a single-client app stop working the moment a Mac, an iPad and an iPhone hit the same backend:

1. **Settings lived only in `localStorage`.** Signing in on a new machine meant setting up the studio again from scratch — 23 toggles, every one of them a decision the writer already made once.
2. **`workspaces` was one row per user.** Fine with one browser. With three devices it becomes a fight: each device writes its own pane tree on every focus change and stomps the others, and a Mac's four-way split is not a layout an iPhone can render anyway.
3. **There was no way to delete an account.** Guideline 5.1.1(v) requires an in-app path that deletes the account itself — not just its data, and not a "email us" link. Without it the iOS app cannot ship.

Two smaller gaps came from the same direction: an offline-created document has no way to be created idempotently once the network returns, and the native apps have no Markdown-to-`.docx` pipeline and should not grow a second one that drifts from the web's.

### Decision

**1. `settings` is one opaque JSON object per user.** `settings.get` / `settings.save {json, expectedUpdatedAt?}`, validated as a JSON *object* (`v.string()` accepts `""`), capped at 64 KiB of UTF-8. The server never looks inside, so adding a setting needs no migration. The price is that the server cannot merge two devices' writes, so the client does that work:

- **Every push is compare-and-set.** The hook tracks which settings *this device* changed and has not had accepted, each with the revision it was at when the request went out. On a lost CAS it takes the winner's values for everything else, keeps the writer's own change, and writes again on top of the winner's stamp. An unconditional whole-object write is how a tab left open overnight silently reverts a week of settings from another device the moment someone toggles one thing in it.
- **An acknowledgement only clears what was actually sent.** A save carries a snapshot of the values at the moment it left; if the writer changes one of those keys while the request is in flight, the acknowledgement covers the *old* value. Comparing revisions clears only the keys the server really received, and the rest are flushed again.
- **A failed save is retried, not dropped, and the work survives a reload.** Offline or rejected, the dirty keys stay dirty, a backoff timer re-sends them, and the key set is persisted in `recto:account-settings:<user id>`. The backoff gives up after six attempts, but a later change or an `online` event resets it — a retry loop that stops permanently is how a laptop that was offline at bedtime is still holding the change at breakfast.
- **Unknown properties are carried through untouched** (`pickUnknown` / `serializeSynced`). `SYNCED_KEYS` is compiled from the running build's `DEFAULTS`, so an older web client's idea of "the whole object" is missing every setting a newer native client added; writing that back would delete them for every device. Chosen over making `save` a server-side key patch because the offline path already forces key-level reasoning on the client, and this keeps the whole-object contract W10–W12 were given.

`updatedAt` is strictly increasing so two saves in one millisecond cannot share a stamp and let a stale CAS pass.

**2. Not every setting syncs.** The split is by whether a setting is about the **writer** or about the **screen in front of them**. `appearance`, `readingScale`, `topToolbar` and `outlineOpen` stay on the device; the other nineteen sync. The full table and its reasoning are in [`10-sync-persistence.md`](./10-sync-persistence.md) §8. `appearance` and `theme` land on opposite sides on purpose — `appearance` answers "is this room dark right now" and already defaults to following the OS, while the palette is taste and taste travels.

**3. `workspaces` is keyed by `(userId, deviceId)`,** with `deviceClass` (`mac` | `ipad` | `iphone` | `web`) and an opaque `json` layout. "Resume from &lt;device&gt; layout" is an explicit query (`workspaces.listForUser` → `workspaces.getForDevice`), never an implicit overwrite. Device rows are capped at 32 per user, least-recently-updated evicted, because a cleared browser mints a new id.

**4. `account.deleteEverything` is an action driving bounded internal mutations, fenced by a tombstone.**

Deletion cannot be one transaction: it is a loop of bounded mutations with an HTTP call to Clerk in the middle, and the user's JWT stays valid throughout. So the order is:

0. **Wait out signed upload URLs from the previous backend, then verify Clerk can see this user.** The first hourly cutover cron records when the old protocol stopped issuing direct storage URLs; deletion stays unavailable for their one-hour maximum lifetime. A secret belonging to the wrong Clerk instance answers 404 to every call, and a version of this that skipped the probe purged the data and then reported `clerkUserDeleted: true` for a user that key had never known. If either check fails, nothing is deleted and nothing is written.
1. **Write an `accountDeletions` tombstone.** While it exists, every user-facing mutation for that user refuses (`convex/accountGuard.ts`, enforced in `documents.requireUserId` and `review.requireDocumentAccess` — the two places that resolve an identity). Without it, a tab left open on another machine or a native client draining an offline outbox recreates rows *behind* the purge — `settings.save`, `workspaces.saveForDevice`, `documents.create` — owned by an account nobody can reach or delete. The account's own reads stay allowed: the deleting client's UI is still rendering, and a read cannot resurrect anything. Reviewers' reads do not: see [ADR-53](#adr-53--deletion-is-limited-by-bytes-and-ends-reviewers-access-first).
2. **Shares, then blobs, then rows**, in batches (64 blobs; up to 256 rows, and fewer when the rows are large: ADR-53). Rows are not touched until the blob phase reports `done`, and a phase that hits its pass cap throws rather than letting the deletion proceed — files the purge has not reached are still fetchable by anyone holding their bearer URL.
3. **The Clerk user, last.** Every step before it is idempotent, so a failure anywhere leaves an account that can still sign in and press the button again. Deleting the identity first strands the data with nobody able to reach it.
4. **A final purge**, catching anything that landed between the last pass and the identity going away.

The tombstone's `phase` (`blobs` → `rows` → `identity` → `purged`) is also what tells a legitimate 404 from Clerk (a retry after the user was already deleted) apart from a wrong-instance 404: only from `identity` onward has this deployment ever asked Clerk to delete the user. It is retained for 24 hours after the deletion finishes — a Clerk session token is valid for 60 seconds past the user's deletion, and a queued mutation can still land in that window — then swept by a daily cron.

Three properties make the continuation safe. The `resumeDeletion` job is scheduled **inside the transaction that writes the tombstone**, so "the account is fenced" and "something will finish it" commit together — scheduling it from the action left a crash window with neither, and stacked another job on every retry. Phases are **monotonic**: an older overlapping run cannot write `rows` over `purged` and un-finish a deletion that other jobs have already observed as complete. And the final sweep after the Clerk call **must report done for both rows and blobs**; if either hits its pass cap the phase stays `identity` and the action throws, so the continuation retries rather than the tombstone starting to expire over unfinished work.

Every step that could recreate state is fenced, including the ones that authenticate outside the guarded helpers: `files.claimUpload` and `files.registerExport` both check the tombstone, because `export.docx` authenticates before rendering and rendering can take long enough for a whole deletion to run underneath it.

`CLERK_SECRET_KEY` is checked before all of this: data gone with the login still alive is the one outcome worse than not deleting.

**4b. Blob ownership is recorded by the server, not inferred, and not split across a round trip.** The `blobs` table maps `storageId → {ownerUserId, kind}`. `_storage` rows carry no owner, and the obvious substitute — "whose markdown mentions this URL" — is wrong three ways: it deletes another user's file the moment a URL is shared between documents, it misses images referenced only from `docNodes` history, and it misses generated `.docx` exports entirely because nothing references those. It also cost a full scan of every document plus the whole `_storage` table on every pass, which is how a purge blows the 16 MiB / 32k-document transaction limits and stops being resumable.

Recording it needs the file and its owner to land together. The first version had the client ask for a signed URL, POST the bytes to storage, then call a mutation to claim the result — and the file exists from the moment that POST returns, so a crash, a closed tab, a refused mutation, or simply a browser tab still running the older code left a file nothing could attribute. **Uploads now go through a `POST /upload-image` HTTP action** (`convex/http.ts`) that stores the bytes and claims them in one server-side step, and deletes what it just stored if the claim is refused. For older tabs, `files.generateUploadUrl` returns a one-hour capability for `/upload-image-legacy`, which uses up the capability and checks the deletion tombstone before it reads the file, then does the same atomic claim. One capability stores one file at most. If that upload fails, the tab must ask for a new URL. The cutover fence covers direct signed URLs issued by the previous backend before this code deployed.

Ownership alone still cannot answer "is anyone else pointing at this file?", and deleting a blob another user's document references would break their document. `blobRefSources` stores the tokens each document/history row depends on, and `blobRefs` keeps one counted aggregate per `(token, owner)`. Every document and node write updates both in the same transaction. `purgeBlobs` therefore queries only the target file's tokens at deletion time: global corpus size cannot disable deletion, and a reference committed after an earlier migration page is still visible. A file another account references keeps its bytes, loses its ownership row, and is reported separately from deleted files. `purgeUnattributedBlobs` uses the same live index to reclaim pre-server-mediated uploads only this account references.

`migrations.backfillBlobOwners` attributes pre-existing files, and deliberately leaves a file referenced by more than one user unattributed rather than guessing. It is fed by `scanDocumentRefs` / `scanNodeRefs`, which build the permanent reference index in cursor pages capped by both rows and bytes, with progress in `migrationProgress`. `cleanupBlobRefs` remains as a no-op for older runbooks.

**4c. Suggestion nodes are attributed, and purged unless the owner built on them.** A reviewer's nodes live in the document OWNER's `docNodes` rows, so nothing keyed to the reviewer reaches them; `docNodes.authorUserId` (indexed `by_author_document`) is what makes them findable.

The decision is structural, not branch-status based. Full and partial acceptance write a new owner-authored merge snapshot, so accepted text survives there. A reviewer node stays in three cases: the owner's document is on it, a tagged version names it, or another node was written from it. The owner may have navigated onto it and typed there, and may have moved away since. Every other reviewer node is deleted; this avoids preserving rejected hunks merely because the branch was marked `accepted`.

Every node that is kept is de-attributed on the spot (`authorUserId` and `branchId` cleared, origin rewritten to `review:deleted-user`), removing the departed user's id and ensuring later passes do not reconsider it.

Nodes go newest first, so a branch that nobody built on is removed from its tip down. Each node needs three small reads and no walk up the history. `PurgePass` ends the pass at its row, byte or query limit, and every pass makes progress. `migrations.backfillNodeAuthors` fills `authorUserId` from the existing `review:<userId>` origin. `backfillNodeBranches` remains for the stored branch metadata but deletion no longer depends on it.

**5. `documents.create` takes an optional `documentUuid`.** A second call with the same uuid returns the first call's document and root node instead of a duplicate holding the same text. Scoped per user (`by_user_uuid`). `documents.rootNodeId` is stored so a replay can hand the root back without walking the history.

**6. `export.docx` is a `"use node"` action running the web's renderer.** `lib/export/docx-render.ts` is imported by both `lib/export/docx.ts` (browser, Blob + download) and `convex/export.ts` (server, Convex storage + a URL the scheduler deletes after 15 minutes). `.md` and `.html` stay local on both platforms — they are string transformations of text the client already holds.

### Sign in with Apple: detected, not revoked

`deleteEverything` reports an `appleRevocation` status and **does not perform TN3194 revocation**. Two inputs are missing and neither is a matter of writing more code:

- **The Apple signing credentials.** `POST https://appleid.apple.com/auth/revoke` needs a `client_secret` JWT signed ES256 with the team's `.p8` key. Team ID, Services ID, Key ID and the key itself are Apple Developer credentials; none are on this deployment, and Clerk never holds them either.
- **A token to revoke.** Clerk's `OauthAccessToken` object has no `refresh_token` field for any provider, and what `GET /users/{id}/oauth_access_tokens/oauth_apple` returns for an Apple account is unverified — Sign in with Apple is not yet enabled on the Clerk instance (W5, N0a).

And deleting the Clerk user does not cover it: Clerk's own Sign in with Apple guide states that deleting the user "does not reset this on Apple's side." So the action detects an Apple external account and reports exactly what stopped it, rather than implying a revocation that did not happen. **This is a release blocker for the iOS build** (plan 023 §10).

### Alternatives rejected

- **A column per setting.** Rejected — the settings shape changes with almost every feature, so it would mean a schema migration each time, plus a window where a native client that knows a key the server does not has that key silently dropped.
- **Sync every setting.** Rejected — it lets a desk at midnight force dark mode on a phone in daylight, and a 1.6× zoom calibrated for a phone onto a 27" monitor.
- **A second table for device workspaces.** Rejected — the legacy row and the device rows are the same concept at two points in a migration, and two tables would leave permanent dead weight. The legacy columns are optional and clearly marked instead.
- **Unconditional (non-CAS) settings pushes.** Rejected. The first cut of this used plain LWW on the grounds that a lost CAS would mean discarding the writer's most recent change — but that is only true if the client resolves a conflict by taking the winner wholesale. Merging per key (the winner's values for everything this device did not touch, the local value for what it did) keeps the writer's change *and* stops a stale tab reverting another device.
- **Deleting the Clerk user first.** Rejected — it strands the data with nobody able to reach it. The chosen order can leave an empty-but-live account, which is recoverable; the other cannot.
- **Relying on the JWT expiring instead of a tombstone.** Rejected — the window is short but real (a Clerk session token is valid for 60 seconds), an offline outbox can replay into it, and the failure is silent: rows owned by an account that no longer exists, invisible to every UI and to the purge that already ran.
- **Inferring blob ownership from markdown references.** Rejected — see 4b. It is wrong in both directions (deletes shared files, misses history-only and generated files) and unbounded in cost.
- **Shipping ES256 client-secret signing anyway.** Rejected — crypto that has never run against a real Apple account, for a provider that is not configured, would read as done and be discovered broken by a rejected app review.
- **Rendering `.docx` in the Convex default runtime.** Not possible: remark-docx compiles OOXML through `docx`/`jszip`, hence `"use node"`.

### Consequences

- The deployed web client keeps working through the deploy: `workspaces.get/save` still serve the legacy row, now found by scanning the user's rows rather than `.unique()` on `by_user` — which would throw the moment a device row exists, inside the old client's own save.
- Each migrating browser reads the legacy row exactly once, to seed its device row. Nothing writes it again. Removing it is a follow-up, not part of this change.
- `lib/studio/use-studio-settings.ts` is now the hook and the action surface only; the shape, defaults and coercion moved to `lib/studio/settings-schema.ts` so the sync layer can validate a blob written by another device. All previous exports are re-exported, so no consumer changed.
- Hydration must not run in the same commit as the first push, or the device sends its pre-hydration settings straight back over the server's. `useSettingsSync` tracks hydration in state, not a ref, for exactly that reason.
- `convex/files.ts:deleteStoredFile` checks the row before deleting: `ctx.storage.delete` throws "Delete on non-existent doc" for a file that is already gone, and an expiry can fire after the account purge removed the same blob.
- The account purge resolves storage references through the permanent index, including `documents.markdown` and `docNodes` history. The backfill pages are capped by rows and bytes; request-path writes keep it current afterwards.
- Deployment needs `CLERK_SECRET_KEY` in the Convex environment (both dev and prod). Without it `account.deleteEverything` refuses up front and deletes nothing.
- After deploy, run `files:startLegacyUploadCutover` once (the hourly cron is a backstop) and wait until its returned `safeAfter` before enabling account deletion. Then run the six migration commands in order: `backfillNodeAuthors`, `backfillNodeBranches`, `scanDocumentRefs`, `scanNodeRefs`, `backfillBlobOwners`, `cleanupBlobRefs`. Each is idempotent and resumable; `cleanupBlobRefs` is now a compatibility no-op because the reference index is permanent. Until the reference scans finish, deletion is correct for new writes and conservative for older rows.
- Image uploads now go to `POST {NEXT_PUBLIC_CONVEX_SITE_URL}/upload-image` with a Convex-templated Clerk JWT, not to a signed storage URL. That is a different origin from the app, so the route answers a CORS preflight.
- Storage tokens are extracted by one function (`convex/storageTokens.ts`) on both sides of every comparison. Deriving one side with `new URL(url).pathname.split("/").pop()` and the other with a regex looks equivalent and is not — a token containing `/` is truncated by the split and kept whole by the regex, and the two then never match.
- `docNodes.origin` is no longer the only reviewer attribution; `authorUserId` is the indexed one, and `review.listOpenBranches` still reads the origin string for labelling. A kept-but-de-attributed node carries `review:deleted-user`.
- `files.registerUpload` and `files.getImageUrl` stay for tabs that still run the old two-step upload. Both return a URL only to the account that owns the file; `/upload-image-legacy` has already recorded the owner.

### References

- [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md) §4.1, §10 · [`03-data-model.md`](./03-data-model.md) §1.2, §3.4–§3.6 · [`10-sync-persistence.md`](./10-sync-persistence.md) §8 · [`11-clipboard-export.md`](./11-clipboard-export.md)
- [App Store Review Guideline 5.1.1(v)](https://developer.apple.com/app-store/review/guidelines/#data-collection-and-storage) · [Apple TN3194 — Handling account deletions and revoking tokens for Sign in with Apple](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple) · [Clerk Backend API — Delete user](https://clerk.com/docs/reference/backend-api/tag/Users#operation/DeleteUser)

---

## ADR-30 — A reviewer continues from their own open suggestions

**Status:** Accepted (2026-12-26). Extends [ADR-40](#adr-40--accepting-suggestions-is-a-three-way-merge-of-what-the-owner-reviewed).

### Context

A reviewer who reopened a shared draft saw only the owner's text. Their next suggestion started from that text and moved the branch head, so the owner's review lost every suggestion from the earlier visit. The status bar said "Saved" whether or not the server had accepted a suggestion.

### Decision

**1. The server returns the reviewer's own open suggestions.** `getReviewerDocument` adds `suggestions` for a `suggester` who has an open branch. It never returns another reviewer's branch. The older fields keep their meaning, so a page from before the release still works.

The server returns `suggestions` only if the version they start from was the owner's current text while the reviewer had access. Without this rule, a reviewer who knew the id of an older version could write a suggestion on it and read that version back. A version counts as shown in one of four ways:

- It is the current version now.
- It was the current version when the share was made. The share row stores it as `headNodeId`. A role change does not move it.
- It was the current version when the reviewer's suggestion on it was saved. The branch stores it as `shownNodeId`. This also counts after a share was ended and made again, because the reviewer saw that text the first time.
- The owner wrote it after the share and it is not marked `offHead`, or the owner wrote on it after the share. A normal save on a version proves that the version was current. An accepted version does not prove that for the `offHead` text just before it.

`offHead` marks text that was stored but never became the current text. Three writes do this: `docNodes.append` (recovered drafts), a `commitEdit` that diverged, and accepting suggestions while the owner has unsaved text, which stores that text just before the accepted version. Every other write of an owner version moves the document in the same transaction: `documents.create`, `ensureRoot`, a normal `commitEdit`, and the accepted version itself. Restoring a version and choosing a wording go through `commitEdit`. The mark stays when the owner later chooses such a text, so `shownNodeId`, or a later save on it, decides for suggestions that were written on it. A branch never stores a reviewer's own version as `shownNodeId`.

One gap stays. A reviewer reopens a draft while the owner is on a version from before the share, or on an `offHead` one. The owner then leaves that version before the reviewer's next save. The server can't tell that the reviewer saw it, so the next visit starts from the owner's text. All three fields are optional. Shares, branches and rows from before this change do not have them, so a stray text that was stored after an old share still counts as shown.

The rule is on the read. A page that was open before the owner's latest edit can still save. `reviewerAppend` also refuses a suggestion written on another reviewer's or the assistant's version.

**2. Text that merges cleanly is shown merged.** If the owner has written since, and nothing conflicts, the reviewer sees the owner's newer text with their suggestions in it. Their next suggestion is written on the owner's current node, so the merge in ADR-40 still starts from an owner node. If something conflicts, or the two texts differ by more than 250 edits, the reviewer continues on their own version and the owner decides. The limit keeps the read short for heavily rewritten drafts.

**3. The browser saves text, one state at a time.** `SuggestionSaver` sends the newest text as a child of the last node the server accepted. Undo is saved the same way, so the branch ends at what the reviewer sees. Undo within the typing pause sends only the text that is left, so a change that was taken back never reaches the owner. If the server refuses a text and newer text is waiting, the newer text is sent. Otherwise a failed save keeps the text, shows "Not synced" and offers another try. The next edit also sends everything that is missing. Typed text counts as unsaved until the server has it, and closing the tab before then asks first.

**4. The page does not follow the owner's later edits while it is open.** An unfocused pane used to take the owner's new text and drop the reviewer's.

### Alternatives rejected

- **Rebuild the merged text in the browser.** Rejected. It needs the owner's history, which a reviewer must not receive.
- **Write a node when the reviewer opens the draft.** Rejected. Opening a draft must not change what the owner sees.

### Consequences

- When a suggestion conflicts with the owner's newer text, the reviewer does not see that newer text until the owner accepts or rejects.
- If the owner goes back to an older version or a recovered draft, and moves away from it before the reviewer's first suggestion on it is saved, the reviewer does not see that suggestion when they reopen the draft. The owner still has it until the reviewer's next suggestion.
- Two open tabs of the same reviewer still replace each other's suggestions: see [`../issues/reviewer-suggestions-in-two-tabs.md`](../issues/reviewer-suggestions-in-two-tabs.md).

### References

- `lib/review/reviewer-sessions.test.ts` · `lib/review/suggestion-saver.test.ts` · `lib/review/use-reviewer-history.test.ts`

---

## ADR-32 — The Mac shows errors in words for the writer

**Status:** Accepted (2026-12-26). Extends [`../../apple/Packages/NATIVE_CORE.md`](../../apple/Packages/NATIVE_CORE.md).

### Context

The Mac put the text of a Swift error on the screen. A writer could read `staleGeneration(expected: 4, actual: 5)`, "Clerk returned no JWT for the "convex" template" or a server request id. When a choice between two versions failed, the banner did not say so. When the server refused a change for good, the banner said "Sync failed" and offered nothing, the same as for a lost connection.

### Decision

**1. Each Recto error type has words for the writer.** They are in `errorDescription`. The technical text stays in `String(describing:)`, which the log uses.

**2. One function chooses what reaches the screen.** `writerMessage(_:otherwise:)` returns the words of a Recto error, of a server error that has a code, and of the system's file and network errors. For all other errors it returns the fallback of the caller, which says what happened to the text and what to do next.

**3. A document that can't sync says why, and offers a copy.** `DocumentState.syncBlock` is set while a queued change is parked. The banner names the reason and has "Export a copy…". The status bar says "Not synced", as on the web. A change that Recto will send again shows a different message, because the writer has nothing to do.

**4. A failed choice shows its reason in the conflict banner.** The two choices stay on screen. A choice made before the other version reaches this Mac used to do nothing. It now says that the other version is missing.

**5. Assist never shows the server's own message.** Its messages name requests, providers and nodes. `AIClient.explain` maps each code to the words that the web uses, and an unknown code gets a general message. A problem with the OpenRouter key shows in the key sheet, where the writer can replace the key.

**6. A move in the history that did not happen says so.** New text can arrive while the move is prepared. The text then stays, and the banner tells the writer to try again.

### Alternatives rejected

- **Show the server's message for a refused change.** It names fields and byte counts, and it can change without a Mac release.
- **Delete the refused change from the banner.** It can be the only copy of that work.

### Consequences

- A new error type without `errorDescription` shows the caller's fallback, never its Swift name.
- A document that was deleted on another device keeps its Mac version, and the banner says so once a change is refused.

### References

- `apple/Packages/RectoSync/Tests/RectoSyncTests/ConvexAPITests.swift` · `apple/Packages/RectoCore/Tests/RectoCoreTests/RefusedTextTests.swift`

---

## ADR-33 — The Mac reads history from where it stopped

**Status:** Accepted (2026-12-26). Extends [ADR-44](#adr-44--history-loads-in-ranges-the-server-orders-the-list-reads-summaries) to the Mac app.

### Context

The Mac read history with `docNodes.listSince`. That query reads the whole history before it filters, so it fails past 8,192 nodes or 16 MiB, and every save ran it again. The Mac keeps the nodes on disk, so it does not need the whole history each time.

### Decision

**1. The Mac subscribes to the same ranges as the web.** `followHistory` in `RectoSync/History.swift` is a port of `lib/history/history-ranges.ts`. Nothing is applied while the ranges have a gap.

**2. Each document keeps the position it has read to.** `documents.historyPosition` changes in the same transaction that stores the nodes, and never goes back.

**3. Reading starts one minute before that position.** Two transactions can commit in a different order from their `_creationTime`, so a node can appear behind the position while the app is closed. A Convex mutation takes far less than a minute.

**4. A node is stored only if its parent is known.** If a parent is missing, nothing from that read is stored and the Mac reads the whole history, page by page. A hole in the tree would look like a conflict, or give the wrong text.

### Alternatives rejected

- **Save the highest position and start exactly there.** Rejected: it loses the later commit described in point 3.
- **Read every range on each open, as the web does.** Rejected: the web has no stored history. The Mac has.

### Consequences

- The first download of a document still reads its whole history, in pages. So does the first open after the update, because no position is saved yet.
- `docNodes.listSince` stays on the server for the Mac app 0.1.9 and earlier.

### References

- `apple/Packages/RectoSync/Tests/RectoSyncTests/HistoryRangeTests.swift` · [`03-data-model.md`](./03-data-model.md) §3.2, §7

---

## ADR-40 — Accepting suggestions is a three-way merge of what the owner reviewed

**Status:** Accepted (2026-12-25). Replaces the accept rule of [`../../plans/010-review-collaboration.md`](../../plans/010-review-collaboration.md) Phase C.

### Context

Accepting a branch wrote the reviewer's copy of the text over the owner's current text. A reviewer's copy starts from an older version, so everything the owner wrote after that version was removed. The diff on screen showed the removal as part of the suggestion.

Accepting also did not check what the owner had read. A suggestion that arrived after the owner opened the diff was applied unread. An accepted or rejected branch could be accepted again.

### Decision

**1. Accept applies changes, not a copy.** `lib/review/merge.ts` finds what the reviewer changed and what the owner changed since the version the reviewer started from, and applies the reviewer's changes to the owner's current text. `getBranchDiff`, `acceptBranch` and `acceptHunks` use the same merge, so the preview is the text that accepting writes.

**2. The merge starts from the reviewer's real starting text.** This is the first ancestor of the branch head that no reviewer wrote. `reviewBranches.baseNodeId` is the owner's head when the first suggestion arrived. The two differ when the owner writes between the reviewer opening the document and that first suggestion. A merge from `baseNodeId` would then read the owner's new text as something the reviewer deleted.

**3. The owner's current text includes the autosaved draft.** Autosave can store text ahead of the head node (ADR-19). When `markdownHeadNodeId` names the head, the merge uses that text. Accept first records it as its own node, so undoing the accept returns to it. Text without that stamp is not trusted, as in ADR-19.

**4. Changes that overlap or touch are conflicts.** Repeated text can make a change's position ambiguous, so a change also conflicts when it could equally sit inside the other side's change. The same change on both sides is not a conflict. The merged text shows the reviewer's version of a conflict and `conflictHunks` marks its hunks. `acceptBranch` refuses while a conflict exists. `acceptHunks` takes a conflicting hunk only when its index is also in `acceptedConflicts`.

**5. Accept names what was on screen.** `getBranchDiff` returns `reviewed` (branch head, owner head, `updatedAt`) and both accepts take it back and refuse if any of it moved. `updatedAt` is included because an autosaved draft changes the text without moving the head, and every write to the draft, accept included, moves it strictly forward. `reviewed` is optional while Mac builds that do not send it are in use: see [`../issues/require-reviewed-heads-on-accept.md`](../issues/require-reviewed-heads-on-accept.md).

**6. Only an open branch can be accepted, rejected or written to.** A repeated accept after a lost response is refused and writes nothing. `reviewerAppend` uses the `branchId` it is given only when that branch is the caller's own and open. Otherwise it uses or opens the caller's own open branch. A node id that exists is accepted only from the reviewer who wrote it: a re-send returns the first answer and changes no branch. The server's clock stamps `createdAt`.

**7. Missing history stops the merge.** `materialize` in `convex/history.ts` throws when an ancestor is missing; it used to rebuild wrong text. `getBranchDiff` then returns `mergeable: false` with the owner's text on both sides, and accepting refuses.

**8. The accept node carries a narrow patch and an explicit writing state.** One node holds one contiguous patch. Mapping ghosts and alternatives through it would drop those between two distant changes, so accept maps them through each change and stores the result on the node. The node that records an autosaved draft (decision 3) gets the same treatment. The snapshot is left out when the row would pass Convex's 1 MiB limit.

### Alternatives rejected

- **Merge from `baseNodeId`.** Rejected: see decision 2.
- **Return the reviewer's text and the merged text in separate fields.** Rejected. Released Mac builds diff `currentMarkdown` against `branchMarkdown` and send hunk indices of that diff, so `branchMarkdown` has to be the merged text.
- **Treat a conflicting index in `acceptedHunks` as the owner's choice.** Rejected. Released Mac builds select every hunk when the diff opens and cannot show a conflict, so that index does not show a choice.
- **Resolve touching changes automatically.** Rejected. The order is usually clear but the meaning is not, and the owner is present to choose.

### Consequences

- Recto for Mac 0.1.9 and earlier show the merged preview and can accept the changes that do not conflict. To take a reviewer's version of a conflict there, the owner uses the web. Later Mac builds follow the diff live, mark conflicts and send `reviewed` and `acceptedConflicts`, as the web does. `previewRuns` in `RectoHistory` has the same 1,500 limit, held to the web by the parity fixtures.
- Beyond 1,000 changed tokens on one side, the merge compares lines instead of words, and past 1,000 changed lines it treats the document as one change. Larger rewrites can therefore report more conflicts.
- Beyond 1,500 changed tokens between the current and the merged text, `conflictHunks.word` is null, `acceptHunks` refuses the word view with `review_too_many_changes`, and the review surface shows lines. Beyond 1,500 changed lines, the line view offers the whole merged draft as one conflicting change. The preview and the accept use the same `reviewHunks`, so they number hunks the same way. The limit keeps both under Convex's 1 second execution limit: the slowest measured preview (150,000 words, 5,000 edits a side) took 0.4 to 0.6 s in Node.
- The hunks come from a second diff, of the current text against the merged text. A hunk that contains a conflict and a neighbouring change is marked as a conflict as a whole.
- In repeated text, that second diff can match different copies of the same words than the merge did, and split one conflict over several hunks. `mergeBranch` therefore returns the text it kept from both sides, and `conflictHunks` trusts the second diff only where the two agree. Every hunk between two such places is marked when a conflict lies between them. It is also marked when several hunks lie there and the second diff deletes, or matches to a different copy, words the owner wrote and the merge keeps. So a change can be marked in the line view although `hasConflicts` is false; `acceptBranch` still accepts that branch whole.
- A rejected or partly accepted suggestion can appear again if the same reviewer keeps writing on top of it.

### References

- [ADR-19](#adr-19--one-edit-is-one-transaction-documentscommitedit) · [`07-undo-tree.md`](./07-undo-tree.md) §5.1 · `lib/review/merge.test.ts` · `lib/review/accept-merge.test.ts`

---

## ADR-31 — The web asks for the OpenRouter key where Assist needs it

**Status:** Accepted (2026-12-26).

### Context

The server stores one OpenRouter key for each writer, and the Mac app has a screen for it. The web had none. A web writer could turn Assist on, but every request failed, and the message named server terms.

### Decision

1. **One dialog adds, replaces and removes the key** (`components/ai/assist-key-dialog.tsx`). The Assist panel always has a row that opens it. The row shows the last four characters of a saved key.
2. **The dialog opens when the key is needed:** when the writer turns Assist on without a key, and when a request fails because the key is missing, refused or cannot be read. `lib/ai/explain-error.ts` sends the event and the studio listens.
3. **The server's own message never shows.** `explainAiCode` turns an error code into words the writer can act on. A code that it does not know gets a general message.
4. **The server names a refusal by OpenRouter** (`nameRefusal` in `convex/ai/provider.ts`): key refused, no credit, request blocked, request not accepted, too many requests, or no answer. A refusal of Recto's own key or credit counts as no answer, because the writer cannot fix it. `POST /ai/transform` sends its status only after the first text or a failure, because a 200 cannot be taken back. An error with an unknown outcome is never named as a refusal.
5. **A rewrite that can run again has a Try again button.** If the text changed, the message asks the writer to select it again, because the old request can no longer apply.

### Alternatives rejected

- **A settings page.** Rejected: the web has no settings page, and the writer would have to leave the failed request to find it.
- **OpenRouter sign-in instead of a pasted key.** Deferred: the server has the two calls (`beginOAuth`, `exchangeOAuthCode`), but neither app uses them. A pasted key needs no redirect away from an open draft, and it is what the Mac app does.

### Consequences

- A new server error code needs a line in `explainAiCode`.
- Production needs `AI_CREDENTIAL_KEY`, or no key can be saved.

### References

- `convex/ai/credentials.ts` · `components/ai/assist-panel.tsx` · **ADR-50**

---

## ADR-41 — A stored draft is judged by its place in the undo tree

**Status:** Accepted (2026-12-25). Supports **D8**, **D10** and **D11**. Completes rule 8 of [ADR-19](#adr-19--one-edit-is-one-transaction-documentscommitedit): only a completed projection retires a draft.

### Context

On open, the client compared `draft.updatedAt` with `documents.updatedAt`. The first is the device's clock. The second is the server's clock, and it moves each time a queued commit lands. A writer who typed three sentences on a slow connection, switched documents and came back lost the last two: the first commit had landed later than the draft was stamped, so the draft looked old and was deleted.

Three more paths lost text. All tabs shared one draft per document, so the last tab to type replaced the others' drafts. A full or blocked `localStorage` threw inside the change handler, before the save and the history commit. The Rich editor reports a change 200 ms after it happens and dropped that report when it closed, so the last words before a sign-out were never stored.

### Decision

1. **A draft records where it was typed.** `baseNodeIds` holds the node under the text, then the ancestors the server had not confirmed, newest first. `serverHeadNodeIds` holds the confirmed head, then every node this client had sent and not seen confirmed, including those sent before the document was last reopened. No clock takes part.
2. **`placeDraft` compares those ids with the tree.** The result is one of:

   | Result | When | What happens |
   |---|---|---|
   | landed | the tree already holds the text or the move | the draft is retired |
   | replay | an undo or redo the server never took, on a head nobody else has changed | the move is sent again |
   | resume | the head is still the one this client knew | the text opens as an unsaved draft on its base |
   | branch | another writer moved the head, undid this writer's commit, or saved other text on a head the draft would leave | the text becomes a node under its base, the document stays on the head, and the writer is told |

   A draft in the old format, or one whose base is not in the loaded history, resumes on the current head unless the head's own ancestry already contains its text. An undo or redo in the old format names no head, so it is never sent again. The writer is told.
3. **A branch uses `docNodes.append`.** It never moves the pointer. The node id is the draft's own id, so a retry cannot add the text twice. The stored copy goes only after the server accepts it. If the server refuses, the node leaves the history panel, and the next open tries again.
4. **Each tab has its own draft slot.** A tab holds a Web Lock for its lifetime. A draft whose tab holds no lock is recovered by the next tab that opens the document. A live tab's draft is never read or moved. Before a client reads a draft, it takes a Web Lock on that draft. It can take the lock only while the draft's own tab holds no lock. It keeps the lock until the draft is gone from storage or the page closes, so two tabs never use the same stored copy. It still takes the draft only if its value is the one it read under the lock, because the draft's own tab may have reloaded and written it since. A tab whose own key another tab uses writes to a new key. A closed tab's draft that storage has no room to move is edited where it is. The old copy is removed only after the new one is written. Overflow notes follow the same rules. Without Web Locks a client cannot tell which tabs are open, so it leaves other tabs' drafts alone. A tab takes a new id only when another page holds its lock for more than a second. Any other lock error leaves the id, and so the draft, in place.
5. **Storage is best effort.** Every read and write is guarded. When a write fails, the save, the history and the close warning still run, and the writer is told once. A recovered draft that cannot move to its own key stays where it is until the server has it, and newer text does not replace it. If the writer switches documents while the newest text has no stored copy, the queued writes are still sent.
6. **The Rich editor reports its last edit before anything reads or replaces its text.** That covers an undo, a version tag, a mode switch, a document switch, the close warning, `pagehide` and any text the app puts in the editor. Text the app puts there is not reported as typing.
7. **A draft is retired only when a confirmed node holds its text.** `updateMarkdown` puts the text in `documents.markdown`, and the next write from any device replaces it. So that save alone does not remove the stored copy or show "Saved". The server must also have answered each edit and each undo that waits before it.
   An edit that was taken back at once leaves the text that a node already holds, or the text that another window saved ahead and that is on the screen. Its draft holds nothing new, so it is retired, also while another window's head waits and no head is known. If it stayed, the draft would wait for a head, and that head would wait for the draft.
8. **Text saved on the head without a node is never covered silently.** Another device can save text there before it makes a node. If this device also holds a draft for that head, the saved text becomes a node first, the draft opens on top of it, and the writer is told. The node id comes from the document's `updatedAt`, so opening the document again does not add a second node.

A write that an earlier host for this document had sent can land after the document reopens. It is the writer's own, so the client moves the head back to the text on screen and does not adopt the late one. This also holds after an undo. For a move to a node that already existed, it holds only until the head next moves. After that, the same move is another device's choice and it stands.

A save sends only an edit that an editor reported. Rich can write the same document in a different Markdown style, so its text alone is not proof of an edit.

### Drafts from the version before tab slots

The version before this one kept one draft per document, under `recto:draft:<documentId>`. A tab on that version can still be open and still writing there, and it holds no lock. So the new version copies that draft and leaves the original. `recto:legacy-draft:<documentId>` records which draft was copied, so it comes back once. If the old tab writes newer text, the next open recovers that too. The original is removed at the first open that is at least a week after it was written.

A writer who closed the old tab a minute before the upgrade gets the text back at the next open, because nothing has marked it as copied.

### Who can see a draft

Drafts are keyed by document and tab, not by account. Recovery starts only when `documents.get` returns the document, and it returns null to anyone but the owner. A second account in the same browser never sees the draft in Recto. The text does stay in that browser profile's `localStorage` until its owner opens the document again, or deletes the account from that browser.

When an account is deleted from a browser, that browser removes the drafts and Overflow copies of the account's own documents. The list of those documents comes from the server just before the deletion starts, and is kept until the copies are removed, because a second try can find the server's list empty. Other open tabs then refuse to write those documents again. Copies of any other document stay, because they can be another account's unsent text. A sign-out removes nothing.

### Alternatives rejected

- **Correct for clock skew.** Rejected: the order of two clocks still does not say whether the server holds the text.
- **Merge the draft into the new head.** Rejected: a silent merge changes prose nobody reviewed. A branch keeps both versions whole.
- **Heartbeat timestamps for open tabs.** Rejected: browsers slow the timers of background tabs, so a live tab can look closed. The browser releases a lock exactly when its tab goes away.
- **Delete drafts on sign-out.** Rejected: that is the text this ADR exists to keep.

### Consequences

- `draftConflict` is set when a draft becomes a branch (`in-history`, with the node that holds the text) or opens over other saved text (`restored`). It stays until `dismissDraftConflict`. Every pane that shows the document renders it as a line above the text (`components/sync/draft-conflict-notice.tsx`). For `in-history`, Compare opens All edits with that node and the current one selected. Compare does not dismiss the line; only the writer does.
- A draft for a document its owner deleted stays in storage, also after the account is deleted. The client cannot tell it from another account's draft.
- Drafts on the account's other devices and browsers stay there after the account is deleted.
- The draft holds the document's text, not the state of an open alternative.
- The client cannot tell whose unconfirmed text is saved on a head. If this device saved it, the writer can see a notice about their own earlier text.
- A new tab can recover the draft of an old-version tab that is still open. Both tabs then hold the text, and the later one to save becomes a branch.

### References

- [`10-sync-persistence.md`](./10-sync-persistence.md) §6 · [`07-undo-tree.md`](./07-undo-tree.md) §5

---

## ADR-44 — History loads in ranges the server orders; the list reads summaries

**Status:** Accepted (2026-12-25). Supports **D8**, **D10** and **D11**. Extends [ADR-41](#adr-41--a-stored-draft-is-judged-by-its-place-in-the-undo-tree).

### Context

`docNodes.listSince` read a document's whole history in one query. It failed past 16 MiB, which a 200 KB document reaches at about 3,850 nodes, and past 8,192 nodes. `documents.list` read every body to return titles, and failed at 418 documents of 40 KB. Both queries ran again on each save: with 2,000 nodes and 100 documents, one save sent 2.5 MB back.

### Decision

**1. History is a set of ranges over `_creationTime`.** The server assigns that value, so an offline device's old clock cannot place a node in the past. `docNodes.listRange` returns one bounded page of `(after, through]`. The client (`lib/history/history-ranges.ts`) subscribes to ranges that together cover the whole history. The last range is open. When a page stops early, the client adds a range that starts where it stopped.

**2. Every range stays subscribed.** Two transactions can commit in a different order from their `_creationTime`. A cursor that only moves forward would lose the later commit. Here that node lands inside a subscribed range, the range runs again, and the client adds a range for any gap this opens.

**3. A save touches only the open range.** A full page does not read past its last node, so a later save does not run it again. Open pages are small (64 nodes or about 32 KiB) and settled pages are large (1,000 nodes or about 2 MiB). `docNodes.newestPosition` marks the border when a document opens.

**4. The client decides only from a whole history.** `useHistoryNodes` returns `undefined` until every range has loaded and none has a gap:

| Decision | What must be loaded |
|---|---|
| First hydration, draft recovery (ADR-41), kept drafts | every range |
| Creating a missing root | every range, with no nodes in any |
| Undo, redo, branches, versions | every range, plus this tab's own unsent nodes |
| Adopting a head from another device | the last whole history; a head that is not in it yet waits in the queue |

While a new range loads, the hook keeps returning the last whole history. It drops that history when the document leaves or the hook is paused. An old list can lack the server's head, and the next edit would then be stored against the wrong text.

**5. `documentOwners` answers "whose document is this?".** The `documents` row changes on each save. A range that read it for the access check would run again on each save, and so would every other range. The owner row never changes. When it is missing, the query checks the `documents` row instead.

**6. The text shows before the history.** (Added 2026-12-26.) The text of a document comes in one small answer. Its history can take many answers. Until the history is whole, the pane shows the server's text in the real editor, read only. The editor takes typing when the history is whole, as before.

- **Which text.** `documents.markdown` shows early only when the server marks it as the text of the current head (`markdownHeadNodeId`, [ADR-19](#adr-19--one-writer-protocol-provenance-checked-drafts)) and this device holds no draft of its own. In that case hydration shows the same text. In every other case, the empty loading screen stays. If the mark is gone for a moment while another window writes, the last text stays on screen.
- **Nothing else sees the early text.** `DocumentSyncState.markdown` stays `null`, and the text is in `openingMarkdown`. The pane does not join the document registry. So autosave, history, undo, comments, Assist and the Lab see the same state as with the empty loading screen.
- **The writer can see that a key does nothing yet.** The editors refuse every change that Recto did not make itself, and they show no caret. A notice says that the document is still opening. It shows after 0.4 seconds, or at once when the writer presses a key.
- **No jump.** The same editor goes from read only to editable. If the text is still the same, Recto does not write it again, and the scroll position stays. The notice lies over the text and does not move it.
- **Each opening starts from nothing.** What a pane remembers about the text it showed is for one opening of the document in one mounted editor. If the text goes away, or the editor does, the pane forgets it. So at the change to editable, the pane always shows the text of the history, and the first key press changes that text.
- **The title and subtitle take what arrives.** The writer cannot reach these fields until the document takes typing, so a field can never keep an older title.
- **Preview waits for the history.** Preview leaves out the text that the writer set aside. The list of that text comes from the history, so an early Preview could show words that the writer took out.
- **A shared document** has no owner history to wait for, and does not change.

**7. `documentSummaries` holds the list fields.** `documents.list` keeps its arguments and result. The row is written in the same transaction as the document. `syncBlobReferences` does this for every write of a body, including a review accept, because each of those writes already calls it. `create` and `rename` do it themselves.

### Rollout

The old queries stay, so the Mac app 0.1.9 and earlier, and open web tabs, keep working. `documents.list` reads the bodies until `migrationProgress` says that `backfillDocumentSummaries` is done. An hourly cron starts the backfill after the deploy, and resumes it if it makes no progress for 10 minutes.

The backfill has two parts. The first copies the list fields of every document and corrects a wrong owner. The second reads `documentOwners` and removes both rows of each document that is gone. Every summary has an owner row, so this finds every leftover. Each step reads at most 64 documents or about 4 MiB, and a step that repeats changes nothing. No body is moved or deleted. Each chain of steps has its own id, and a chain stops when a newer one starts.

**If this backend is rolled back, do this to deploy it again.** The older backend changes documents without changing their summaries, so the saved progress is no longer true, whether the backfill had finished or not.

1. In the commit you deploy, give `SUMMARY_BACKFILL` in `convex/documentSummaries.ts` a new name, such as `backfillDocumentSummaries2`. The new backend then finds no saved progress, and `documents.list` reads the documents from its first request.
2. Deploy.
3. Immediately after the deploy, run `bunx convex run --prod migrations:resumeDocumentSummaries '{"restart":true}'`. If you do not, the hourly cron starts the same backfill.
4. Run `bunx convex data migrationProgress --prod` until the row with the new name shows `done: true`. The list reads the summaries from then on.

If you deployed without step 1, run step 3 at once. Until it runs, the list shows old titles and deleted documents, and it lacks the documents made during the rollback. The Mac app removes its copy of a document that is not in the list, unless that copy has unsent work, and downloads it again after step 3.

### Alternatives rejected

- **A `(documentId, createdAt)` index and a cursor.** Rejected: `createdAt` is the client's clock. A node from an offline device sorts before the cursor and never arrives.
- **A sequence number per document.** Rejected: it needs a backfill of all history and a change to every path that inserts a node. `_creationTime` with subscribed ranges gives the same guarantee without either.
- **Convex `usePaginatedQuery`.** Rejected: its last page keeps growing until it is split, and each save re-sends that page.
- **Load only the path from the head to its snapshot.** Rejected for now: undo, branches and draft recovery would each have to handle nodes that are not loaded.
- **Let the writer type before the whole history is there.** Rejected: a head node and its snapshot are enough to show the text, but not to save to it. Where a held draft belongs (ADR-41), whether a lost reply was in fact stored, what undo goes back to, and what a second window did are all read from the whole tree. A decision from a part of the tree can put typed text on the wrong node.
- **Hold the keys that are pressed early and type them later.** Rejected: the text can change until the history is whole, and the caret has no certain place in it.
- **Show the early text as plain HTML.** Rejected: the lines break in other places than in the editor, so the text jumps when the editor takes over.
- **Move bodies out of `documents`.** Rejected: every reader of a body would change. The list needs only a copy of six small fields.

### Consequences

- One save at 2,000 nodes and 100 documents sends about 65 KB back, most of it the document's own 50 KB body. The history part does not grow with the history.
- Opening on the web still downloads the whole history: 21 MB for 5,000 nodes of a 200 KB document, in 11 steps. The writer can read the text before that, but the time until the writer can type does not change. On a slow link (9 Mbit/s, 170 ms round trip) with 10,000 edits, the text shows after 1.3 seconds instead of 17.7, and the editor takes typing after 17.6 seconds.
- `documents.list` returns one array, so it fails past 8,192 documents. A larger library needs a paginated list in the switcher.
- A new write path that changes a title, word count or `updatedAt` must update the summary. `convex/documentSummaries.test.ts` compares the list with the documents after each kind of write.
- `documents.updatedAt` and the summary are equal after every write, so the Mac app still learns about remote edits from the list.

### References

- [`03-data-model.md`](./03-data-model.md) §1.1, §3.1, §3.2 · [`07-undo-tree.md`](./07-undo-tree.md) §7

---

## ADR-43 — Rich mode keeps the text it was given

**Status:** Accepted (2026-12-25). Supports **D1** (Markdown is canonical), **D2** (no convert on every mode switch) and **D11** (the editor owns live text).

### Context

Rich mode read a document back in Milkdown's own form. A tight `-` list came back as a loose `*` list. `<br>`, unused link definitions and the words after a fence's language were dropped. An opening `---` block was parsed and written again, or deleted when it was not YAML. So opening a document changed it, saved it and added a history node.

The pane also decided that a seed had landed by comparing text. Those texts never matched, so it seeded the same document every 30 ms for six seconds, over anything typed in that time.

### Decision

1. **Rich keeps the seeded text for every top-level block the writer did not edit.** This is Milkdown's `preserveSourceCtx` (7.25). An edited block is written with `CANONICAL_STRINGIFY`. `remarkMarker` is left out of the preset, because it would write typed emphasis as `*` instead of the canonical `_`.
2. **A document that arrives canonical stays canonical. One that does not keeps its own form.** Earlier versions saved `*` lists. Opening one of those writes nothing, and an edit changes only the block it is in. Raw mode shows the canonical form, but a view switch without an edit gives back the saved text.
3. **`splitFrontmatter` returns the frontmatter bytes and the body bytes, and the two together are the input.** A header edit rewrites only the lines of that field. A `---` block that is not a header is body text, so Rich shows it. [`06-markdown-dialect.md`](./06-markdown-dialect.md) §4.3 says which blocks are headers.
4. **The editor holds a seed until it can show it. The pane seeds a document once.** After that, one pane is the document's primary pane: the active pane, or the first open pane when the active pane shows something else. While that pane is active, only `useDocumentSync` and the history hook replace its text. A second pane takes a new projection only while the primary pane shows that same text, so an older commit never lands. A projection that was skipped is tried again when the typing stops. When a pane becomes active, or becomes primary because another pane closed, opened another document or went to Preview, the last words are recorded first and that pane then shows them.
5. **Rich reports its own edits.** A plugin reports an edit after 200 ms, or before anything reads or replaces the text. It replaces Milkdown's listener, which could deliver old text after a seed and missed text typed again after an undo. A programmatic seed carries `addToHistory: false` and is not reported. An edit in Rich also cancels a Raw update that is still on its way to Rich, at once and not when the edit is reported. An editor that a view switch hid reports nothing and is not connected to the other pane.
6. **A paste or a drop from outside is reported at once, as its own undo step.** The typing before it is a separate step. An uploaded image goes in only when its editor still holds the live text. If the writer changed the view, the document or the pane of the same document, the image is left out and a message says so.
7. **What the page hides stays, even when every block was edited.** Link definitions that no block used, and Windows line ends, are written back.
8. **The writer's Raw text wins.** A switch from Raw gives back the saved text only when nothing was typed in Raw. A header edited in Raw also reaches the Rich pane beside it.
9. **An image loads only from a safe address:** `http`, `https`, a relative address, a `blob:` of the app or a raster `data:` URL. Others stay in the Markdown of a saved document, but the page gets no `src`. Pasted and dropped content loses them.

### Alternatives rejected

- **Normalise Milkdown's output on every read.** It fixes the list form, but it cannot bring back what the parser dropped, and it rewrites documents that were saved in another form.
- **Migrate the saved `*` lists.** It would write to every affected document for no gain to the writer.
- **Hide an unreadable `---` block and keep its bytes.** The writer would not see text that is in the document.

### Consequences

- **A reference link in an edited paragraph becomes an inline link.** Its definition goes when no other block uses it. The words and the target are kept. Reference links in other paragraphs do not change.
- A definition that was in use goes with its last reference. A definition that was never in use stays.
- Inside an edited block, layout becomes canonical: table padding, two-space line breaks and character references such as `&copy;`.
- Editing one item of a `*` list rewrites that whole list with `-`, because a list is one block.
- Preview, the exports, the word count and the title also show an opening `---` block that is not a header. The one exception is a header with a syntax error: it never gives the document its title.
- The Mac editor still hides every opening `---` block in Rich and Preview. See [`mac-editor-hides-an-opening-passage.md`](../issues/mac-editor-hides-an-opening-passage.md).
- With smart paste off, ProseMirror inserts a pasted block itself. A block pasted into the middle of a sentence can then leave `&#x20;` before the rest of the sentence.
- The first read after an edit also normalises the document. A document with Windows line ends or an unused definition is written one more time on that read. The result is cached, so later reads of the same text cost nothing.
- An uploaded image that is left out stays in storage. The writer adds it again.

### References

- [`06-markdown-dialect.md`](./06-markdown-dialect.md) §4.3, §5 · [`10-sync-persistence.md`](./10-sync-persistence.md) §3
- `lib/editor/milkdown/fidelity.test.ts` · `lib/editor/two-panes.test.ts` · `components/workspace/pane-editor.test.tsx` · `components/workspace/live-panes.test.tsx` · `lib/markdown/frontmatter.test.ts`
- [Milkdown releases](https://github.com/Milkdown/milkdown/releases)

---

## ADR-45 — The Mac tells its own text from the server's

**Status:** Accepted (2026-12-25). Supports **D8**, **D10** and **D11**. Extends the server draft rules of [ADR-19](#adr-19--one-edit-is-one-transaction-documentscommitedit) to the native apps.

### Context

The Mac lost text, or stopped following a document, in six ways:

- It stored a web draft in the same column as a draft typed on the Mac. It then committed that text as its own edit, which made a conflict nobody caused.
- It deleted a document when a library list did not contain it. A list can be older than the document.
- One failed read ended the library subscription until the next relaunch.
- A conflict choice cleared words that were still in the draft.
- A lost reply followed by a web edit looked like a conflict.
- A node that the server refused as too large blocked every later edit in that document.

Undo and redo could also move into a reviewer's suggestion, because they took any parent and the newest child of any origin.

A review of the first fix found the same mistake in more places. The Mac read a value, waited for the network or the disk, and then wrote a decision that the value no longer supported.

### Decision

1. **A draft records where it came from.** `documents.draftFromServer` marks the server's text. Newer server text replaces it. Close, flush and timers do not commit it. Sign-out does not count it. The first local edit makes the draft local, and the server never replaces a local draft. A draft with the same text as the head holds nothing new, so it is not local. A save names the text it was typed on: a key typed before the editor shows a newer web version goes on the old head, and the conflict rules apply.
2. **Undo, a jump and a conflict choice commit a server draft first.** These actions replace the text on the screen, so the text becomes a node in the history before it goes. Undo, redo and a jump read the store first, so they see a server draft that arrived a moment before. If the writer types while the move is prepared, the move stops and the text stays. A move that is cancelled, or that something else overtakes five times, stops too.
3. **Migration v12 marks an existing draft as the server's only with proof.** The row must have no editor write mark, no stored caret, no queued job, no held queue and no conflict, and the server's stamp must name the local head. Every released build writes the mark with each typed draft. Migration v5, which adds the mark, sets it on each draft that is older than the mark. Any other row stays local, because a wrong guess there costs a needless conflict and a wrong guess the other way costs text. A marked row also forgets its last read time, so the next library read fetches the body again. The mark that v5 sets does not reach a database that passed v5 before the first release, and that is accepted because only development builds made such a database.
4. **Only the document's own query proves a removal.** A list that lacks a document makes the Mac ask for that document. It deletes the row only when the server answers that there is no document. A read that ends without an answer, or that was cancelled, is a failed read.
5. **A failure stays with its document.** The other documents still update. The Mac retries the failed read with the outbox backoff, reopens a subscription that ended, and releases a queue that a failed read left on hold. All of this stops with the engine.
6. **A conflict choice is one transaction.** The Mac holds the queue and waits for the call in flight. Then one transaction checks the text, the draft revision and the conflict, turns the draft into a node, and resolves. If one of them moved, nothing changes: the draft, the queued jobs and the conflict stay, and the resolver throws `StoreError.resolutionRaced`, whose message asks the writer to choose again. A hold that a crash left behind is released at the next start, or becomes the conflict again. When the writer keeps the Mac's text, the new node carries the ghosts and alternatives of that text, from the draft when there is one, and never those of the other side. Words typed during the choice become a node after the usual idle time.
7. **Undo and redo skip suggestions.** Undo takes the nearest ancestor that is not a suggestion, and `canUndo` uses the same rule. Redo ignores nodes with an origin that starts with `review:` or `ai:review:`, and it does not move at all from a suggestion or from a node below one. `review-accept`, `ai:<label>` and `restore` are the owner's own edits and stay redoable.
8. **A commit is accepted when the server's head descends from it.** The Mac does not record the new pointer revision in this case, so a queued undo cannot overwrite the web edit. A pointer move carries an id, and the server answers a repeated move as it did the first time. So the Mac never takes the same undo from another device for its own. This needs the Convex functions of this change in production before the Mac app is released.
9. **A refused node leaves the queue when the document moves on.** Each queued reference to that node becomes its parent, which is where the server still is. The first node after it gets a new parent and a new patch. The refused node stays in the local history. A jump to it commits a copy, because the server has no such node.
10. **A pointer move or a draft that is too large holds nothing back.** Newer text replaces a refused draft. After a refused pointer move, the next commit goes up as a node on its own and a new pointer move follows it, because the server's head never reached the commit's parent. A rename or a delete goes past any refused job, and a delete that succeeds removes the document's whole queue with its row. The Mac also refuses a node over 950,000 bytes itself, because `docNodes.append` fails on such a node without a refusal code.
11. **The transaction that writes a decision checks it again.** Reconciliation compares the local head, the pointer revision, the conflict and the hold with the values it read. When one changed, it reads again and decides again. A late reply never closes a conflict and never takes the server's position back. A conflict reply that names no head is a failed call, so the commit stays in the queue.
12. **The engine has one set of sockets, one drain and one login.** A second `start()` only asks for a drain. The engine does not talk to Convex while the sign-in to Convex is replaced. Work asked for in that time runs after it, and a stopped engine writes nothing. That sign-in refuses a session other than the one whose work is in the queue. `stop()` also waits for the tasks of documents that were just closed. A document created on the Mac gets its subscription when the server gives it an id.
13. **A document says `synced` only when the server has its text.** An empty queue settles a document that failed before, and a remote head that waited is adopted. A refused job, a held queue or typed text that the server does not have prevents it.
14. **The server keeps web text that the Mac replaces.** A commit, an undo and a retried draft can overwrite a web draft that the Mac never showed. The Mac sends the server time of the last text it has seen, and the server keeps newer text in the history in the same transaction as the write ([ADR-19](#adr-19--one-edit-is-one-transaction-documentscommitedit) item 9). The Mac read the document before each write in an earlier version. That left a gap between the read and the write, and cost one read for each commit and each move. A web draft that the writer saw and typed over becomes a step in the Mac's history in the same transaction as the key.
15. **Text typed over a draft that changes is merged line by line, and the typed text wins.** The Mac holds typed text while it keeps a wording or applies a rewrite, and while an input method has a composition open. Then it compares each side with the text that the writer saw. The comparison is by line, and a line without words belongs to the line before it. Changed lines next to each other are one change, without the start and end that both texts share, cut only between words. Above 500 changed lines, the whole stretch is one change. Changes that do not overlap all go in, whole. At the same place, the other text goes first. One space goes between two words that would touch because of both changes. A change that joins two words on its own stays as its writer made it. Where changes overlap, only the typed text goes in, and the other text stays in the history: a kept wording and a rewrite are their own steps, and web text is a step or becomes one in the transaction that saves the typed text (item 14). An earlier version merged single words. It lost, doubled or moved words in three reviews, because no rule can know which copy of a repeated word belongs to which change. A selection moves only when no change touches it. It is lost when a change touches it, or when repeated text makes its place uncertain.

### Alternatives rejected

- **Compare texts to find a server draft.** The Mac can type the same words as the web. Text does not say who wrote it.
- **Mark every existing draft without an editor write mark as the server's.** A caret, a queued job or a conflict on the row is a sign of local work.
- **Retry a raced conflict choice without asking.** The writer chose between two texts, and one of them has changed.
- **Move the head to a new node after a refusal.** An open window holds the old head, so its next commit would fail. A new parent for an unsent node changes nothing that another device has seen.
- **Upload the refused node on its own.** `docNodes.append` cannot make a body smaller.
- **Give the commit after a refused pointer move a new parent.** The server already has its real parent, so the history can stay as the writer made it.
- **Repeat an undo that typing overtook.** The second undo would remove the words that were just typed.

### Consequences

- A conflict that the old build already recorded still needs a choice.
- The writer hears about a refused node through `jobUnsendable`, as before. Sign-out does not count a refused node after the document moves on, because its text is history and not the document.
- The web skips suggestions that are direct children of the current node. The Mac also refuses to redo from a suggestion or below it.
- [`NATIVE_CORE.md`](../../apple/Packages/NATIVE_CORE.md) holds the details for each package.

---

## ADR-46 — Typing costs one serialization per pause

**Status:** Accepted (2026-12-25). Extends **ADR-19** (one edit is one transaction) and **ADR-41** (draft recovery).

### Context

In Raw and Vim, each key turned the whole document into canonical Markdown twice and counted its words. In a 100 KB document a key took about a quarter of a second to appear. Each pause then uploaded the text twice: `updateMarkdown` sent it, and `commitEdit` sent it again with the node.

### Decision

1. **A key passes on the text as typed.** `TextSnapshot` (`lib/editor/text-snapshot.ts`) holds the typed text and makes the canonical Markdown on the first request. CodeMirror returns one snapshot for each document version, so all readers of a version share one serialization. `getCanonicalMarkdown()` always describes the current text.
2. **The crash copy is still written on every key.** Raw and Vim store the typed text with `asTyped: true`. Recovery makes it canonical. No timer sits between a key and storage.
3. **History groups typed text and serializes a group after it closes.** One task serializes and the next task commits, so a key can run between them. `flush()` does all of that work at once. Undo, a version tag, an AI accept and a mode switch call it first.
4. **`commitEdit` is the upload for a pause.** It carries the text, the word count and the derived title. The autosave waits while history has an open group, and sends nothing when a commit with the same text is on its way. `updateMarkdown` stays for text that no commit carries.

### Why one upload is safe

- **Conflicts.** `commitEdit` names the head it expects, and the server refuses it when the head moved. An `updateMarkdown` sent beside a commit was refused in the same case, so it protected nothing extra.
- **History not ready.** Without a known head, the autosave already sent nothing. The text stays in the crash copy and goes out when the head arrives.

### Alternatives rejected

- **Write the crash copy on a timer.** Rejected: a crash would lose the words typed since the last write.
- **Serialize in a worker.** Rejected for now: undo and close need the canonical text at once, so the main thread would need the same code path anyway.
- **Keep both uploads.** Rejected: the second one costs a full copy of the document for each pause and adds no protection.

### Consequences

- The word count changes at a pause, or about every 5 s of unbroken typing. It no longer changes on every key.
- A node leaves out its snapshot when the patch and the snapshot together would not fit in one row. A later node takes the snapshot. A single patch over the limit is still refused, as before: the text stays in the crash copy and the document shows as not synced.
- Rich mode still serializes when it reports a change. Sync and history now share that result.
- Rich mode reports a change 200 ms after the last key, in separate tasks: write the Markdown, parse it, then make it canonical and report it. A key can run between them, and it cancels the tasks that are left. An undo, a save or a mode switch still reports at once.
- One parsed tree of the latest text serves the canonical form, the word count, the outline and the flags list. Code that reads this tree must not change it.
- `updateMarkdown` can still send text beside a commit in one case: an edit that changes nothing in the canonical text, such as a space at the end of a line, arrives while a commit is in flight. That save is safe, because the server refuses one that names a head it does not have.
- The outline and the flags list read the document only while a panel or the headings palette shows them. They read the live text before the first paint when one opens. After that, they wait until the editor has reported the last key. Ghosts and alternatives wait in the same way.
- Some work in Rich mode is still one task for the whole document. A text that keeps the writer's own Markdown style is written and checked in one Milkdown call. An autosave or a save confirmation that finds an unreported edit converts the text at once. A key that lands on that work waits for it.

### References

- [`10-sync-persistence.md`](./10-sync-persistence.md) §2, §6 · [`07-undo-tree.md`](./07-undo-tree.md) §5

---

## ADR-47 — The editors load after the studio

**Status:** Accepted (2026-12-25). Extends **ADR-46**.

### Context

The studio page loaded both editors, the preview, the HTML export and the prose linter before a writer could do anything. That was 919 KB of compressed JavaScript. A writer needs one editor to start.

### Decision

1. **The page loads one editor first.** `lib/editor/load.ts` holds the Rich editor, the source editor (Raw and Vim) and the preview, each behind an `import()`. A pane loads the one its mode needs. The others load when the browser is idle, so a later mode switch, paste or export also works offline.
2. **A mode switch waits for its view.** Until the code is there, the writer stays in the current editor and every key goes there. The switch then takes the newest text. Find waits in the same way.
3. **A failed load can always be tried again.** `lazyModule` (`lib/loading/lazy-module.ts`) forgets a failed import. A failed switch leaves the writer where they were and says so. A failed first load shows a message with a button, never an empty editor.
4. **An editor module is imported only through `lib/editor/load.ts`.** One static import, even of a small helper in the same file, puts the whole editor back into the page. Use `import type` for types.
5. **The writing check worker says when it has started.** If it does not within 10 s, the main thread checks the text, in short parts and only when idle. Webpack resolves the worker's packages with the `worker` condition, because their browser builds need a `document`.

### Alternatives rejected

- **Split Vim or paste conversion out of the editors.** Rejected: neither is in the first load any more. Each split would add a state in which the editor is open but a key or a paste has to wait.
- **Load the YAML parser on demand.** Rejected: every reader of a document splits off its frontmatter synchronously.

### Consequences

- The editor follows the first load of the studio. ADR-57 gives the current size.
- The preview renders when the writer opens it, not while they type.

### References

- [`04-editor-modes.md`](./04-editor-modes.md) §6.2 · [`02-architecture.md`](./02-architecture.md) §6.3

---

## ADR-48 — A request that never settles frees its text after 31 minutes

**Status:** Accepted (2026-12-25).

### Context

One transform, one review and one Lab run at a time may hold a source node. The hold prevents a second charge for the same text while the first result is still possible. A run whose action was killed, or whose provider connection dropped, stays in `reserved`, `provider_started` or `outcome_unknown`. Only `reserved` could be cancelled. For the other two, only an edit to the draft released the text.

A review also makes up to eight provider calls. The consent, sharing and deletion checks ran before the first call only, so a review kept sending the draft after the writer withdrew consent.

### Decision

**An unsettled run holds its text for 31 minutes** (`AI_RUN_LIFETIME_MS` in `convex/ai/runLifetime.ts`). The time starts at `providerStartedAt`, or at the reservation if no call started. Convex stops an action after 30 minutes, and every provider call runs inside one action. The other minute is the margin. The SDK timeout is not the limit. It is 10 minutes for each call, it covers only the wait for response headers, and a review makes several calls.

**Age is checked when a row is read or a run is reserved.** `latestRecoverable` stops returning the old run, and `begin` releases every old run on that text when the writer starts or retries a request. `cancel`, which the web's **Check status** button calls, also releases it. A mutation always reads the current time, so a screen that stays open past the limit needs no reload.

**Release does not settle the run.** A released run keeps its status and gets `acknowledgedAt`, so a late settlement still records its usage and output. The result of a released run is never applicable. It cannot change the draft, add comments or replace a newer run. A `reserved` run becomes `cancelled`, because no provider call started.

**One request id is never billed twice.** A run can restart under its own id only if the provider did no work: no call started, or the provider refused it with a 500, 502, 503 or a 4xx status other than 408. OpenRouter sends an error status only if no model accepted the request ([errors and debugging](https://openrouter.ai/docs/api_reference/errors-and-debugging)). After a timeout (408, 504), any other 5xx, a lost connection or an error in the stream, the provider may have done the work, so the run becomes `outcome_unknown` and its id is not sent again.

**A reply cut at its token limit is refused.** When `finish_reason` is `length`, the usage is recorded, the run becomes `failed` with `ai_text_too_long`, and the text is free for another request at once. Nothing from the reply is used. The one exception is the metaphors pass: a cut reading is dropped and the other readings still count. The limit for a rewrite or for other wordings grows with the size of the passage, up to `MAX_REPLY_TOKENS`. A passage that needs more is refused before the provider is called.

**Each attempt has its own row.** A restart replaces the row. An attempt that was overtaken holds the id of a row that no longer exists, so it cannot start, fail or settle the attempt that replaced it.

**An embedding request gets a new attempt after 31 minutes.** Its id comes from the text, so without a new id the text could never be embedded again. `begin` leaves the old row as it is and adds a row with the id `<id>#2`, then `<id>#3`. The client keeps sending the same id. Calls at the same time share the newest attempt, and a replay returns the newest attempt.

**The web can retry a request that the server never stored.** The server has no row if the request was lost or refused. If the server refused it, the writer can retry at once. If no answer arrived, the writer can retry 31 minutes after the request was sent.

**Each provider call in a review needs permission.** `authorizeNextCall` checks the whole run boundary again: consent, the same acceptance that the run started with, no share, no document or account deletion, and an unchanged draft. A refusal marks the run `failed` with the reason and releases the text. Usage from the earlier calls stays recorded. Transform, embedding and most Lab runs make one call, which `markProviderStarted` already guards. The metaphors pass sends three calls at once, so its refusal waits for the calls already sent. If one of them has no known result, the run becomes `outcome_unknown`.

**A trace needs the same permission.** The LangSmith client sends nothing in the background (`manualFlushMode`). Each action sends its trace once, at the end. `traceAllowed` checks consent, sharing and deletion again before every request to LangSmith, retries included. If permission is gone, the trace is dropped. The whole send stops after ten seconds, so an outage at LangSmith does not hold the action.

### Alternatives rejected

- **A scheduled job that settles old runs.** Every path that a stopped run blocks reads the row first, so the age check is enough.
- **Release `outcome_unknown` at once.** The provider may still be charging for the first request.
- **Mark old runs `failed`.** A late settlement would find a closed run and lose its usage.
- **An attempt number on each row.** Every mutation in the run would need a new argument, and actions that are in flight during a deploy would not send it.

### Consequences

- A request that has already left for the provider or for LangSmith cannot be called back. If the writer withdraws consent during a call, the provider still has that request. Its usage is recorded and its result is not applied.
- A stopped run can hold its text for up to 31 minutes. An edit still releases it sooner.
- A stopped run still counts against the request rate limit. It has no `aiUsage` row when its cost is unknown, so the usage summary does not include it.
- If Convex raises its action limit, `CONVEX_ACTION_LIMIT_MS` must follow.
- A timeout at the provider (408, 504) or at the CDN in front of it holds the text for up to 31 minutes, because the provider may have done the work.
- An embedding request that never settled is sent again after 31 minutes without an action from the writer. The first request may also have been billed.

### References

- [Convex limits: execution time](https://docs.convex.dev/production/state/limits#execution-time-and-scheduling) · [`../../plans/023-native-apple-apps.md`](../../plans/023-native-apple-apps.md) §8 · `convex/ai/runs.ts` · `convex/ai/review.ts` · `convex/ai/provider.ts`

## ADR-49 — A review reads only the versions it needs, and one open review has a limit

**Status:** Accepted (2026-12-26). Extends [ADR-30](#adr-30--a-reviewer-continues-from-their-own-open-suggestions) and [ADR-40](#adr-40--accepting-suggestions-is-a-three-way-merge-of-what-the-owner-reviewed).

### Context

Each review function read every node of the document. A 100 KB draft with 5,000 nodes cost 11.2 MiB for each suggestion that a reviewer typed. Convex stops a function at 16 MiB or 4,096 index reads, so a longer history made reviews fail for good. A reviewer could also add nodes without a limit.

A share matched any account with the invited email, also when the account said that the address was not verified, and also after another account had taken the invite. Comments showed the email of a person without a name to every reviewer. When a share ended, the draft left the screen, and with it any text that was not saved.

### Decision

**1. `HistoryPath` (`convex/historyPath.ts`) is the only way that review code reads history.** It reads a node by id, or walks up from a node to the nearest snapshot. A node and its parent are usually neighbours among the nodes of one author, so the walk is one range read on `by_author_document`. It starts a new range where they are not neighbours. The text it returns is the same as before, and a missing ancestor is still refused.

**2. The branch stores its fork and its size.** `reviewerAppend` writes `forkNodeId`, `nodeCount` and `byteCount` on the `reviewBranches` row. All three are optional. The next suggestion on an older row counts them once.

| 100 KB draft, 5,000 nodes, heads 49 nodes after a snapshot | Rows before | Rows now | KiB before | KiB now |
|---|---|---|---|---|
| Save one suggestion | 5,007 | 56 | 11,506 | 219 |
| Save the first one on an older branch of 549 nodes | 5,007 | 556 | 11,506 | 1,286 |
| Open the shared draft | 5,006 | 108 | 11,505 | 433 |
| Compare | 5,005 | 107 | 11,505 | 433 |
| Accept | 5,013 | 114 | 12,006 | 730 |
| Accept, with a ghost made 549 nodes ago | 5,013 | 613 | 12,006 | 1,780 |
| List open reviews | 5,006 | 3 | 11,505 | 101 |

**3. A walk stops before Convex stops it.** `HistoryPath` leaves 5 MiB and 2,000 queries of the function's limit for the rest of the work, and stops after 16,000 nodes. Past that, the function refuses with `review_history_too_long` and changes nothing. The comparison shows the owner's text and says why it can't merge. The owner can always reject. Three walks can be long: an older branch without a stored fork, a suggestion written on a node that is not the head of its branch, and ghosts or alternatives that were last changed very far back.

**4. One open branch holds at most 6,000 nodes and 8 MiB.** The next suggestion is refused with `review_full`. The reviewer's text stays on screen as "Not synced", and the message says that the owner must accept or reject first. After that, **Try again** saves the text.

- A node ends after a pause of 500 ms, or after 5 seconds of typing. Eight hours of typing without a stop is 5,760 nodes. If half of the day is typing, the average node can be as short as 2.4 seconds.
- A node without a snapshot is about 355 bytes. Every 50th node holds the full text. For a chapter of 8,000 words (48 KB), 5,760 nodes are 7.7 MB. The limit is 8.4 MB.
- For a text of 100 KB, the byte limit is reached after about 3,500 nodes, or 4.8 hours of typing without a stop. For a text near the 950 KB maximum, it is reached after about 430 nodes.
- Mac 0.1.8 reads a whole history in one function, so it can open 16 MiB at most. One reviewer can use half of that.

A new branch opens only after the owner closes the last one, so the limit is per document and reviewer.

**5. An invite matches by email only until someone takes it.** After the first write, the share belongs to that user id. A token that says `emailVerified: false` never matches by email. A token without the claim still matches, because we can't see whether the production token has it, and a stricter rule could lock out every reviewer.

**6. A comment never shows an email to a third person.** Without a name, the author is "Owner" or "Reviewer". Older rows keep the email. Only the owner and the author see it.

**7. Losing access is an answer.** `listComments`, `getReviewerDocument` and `documentShareState` return null without access. A shared draft whose text is on screen stays open when the share ends, with a notice to copy the text. It keeps its title. Adding comments and Assist are off. A link that opens no document leaves the studio as it was and says so.

### Alternatives rejected

- **Read ancestors one by one.** Rejected. A walk of 4,096 nodes would use every index read.
- **Snapshot every suggestion.** Rejected. It makes reads short and storage very large.
- **Count the nodes for "N edits".** Rejected. The number is only shown, so it comes from the branch row. A human branch from before this change shows 1 until its next suggestion.
- **Require a verified email.** Rejected until the claim is confirmed in a production token.

### Consequences

- A reviewer who makes a new account with the same email needs a new invite. The owner removes the old share first.
- Each reviewer has their own limit. Ten reviewers can add ten times as much.
- Mac 0.1.8 gets null where it got a refusal when a share ends. It can't decode null as a list, so it takes the same error path as before.
- A taken node id gets the answer of an unknown parent. A free id is still accepted, so a reviewer who guesses ids can still tell the two apart.

### References

- `lib/review/history-path.test.ts` (compares with the whole-history answers) · `lib/review/branch-limits.test.ts` · `lib/review/access.test.ts` · `lib/workspace/reviewer-panes.test.tsx` · `lib/handoff/use-document-deep-link.test.tsx`

---

## ADR-50 — One side panel and three menus

**Status:** Accepted (2026-12-25).

### Context

Each feature had added its own button and its own panel. With one document open at 1440×900 the app showed 35 controls. Six side tools used different frames; some covered the text or the status bar, and several could be open together. The measured baseline is in [`../quality/scores.md`](../quality/scores.md).

### Decision

- Outline, Notes, Overflow, Comments, History and Assist are tabs of one **side panel** (`components/side-panel.tsx`). One is open at a time, the draft stays editable, and nothing is covered on a desktop. On a phone the panel fills the screen, and it closes when a tool acts on the draft or shows a passage. Wordings take the lower half of the screen, so the passage stays in view.
- The top bar holds the document name, the command palette, three menus (**share and export**, **view options**, **account**) and the side panel button. Settings live in view options.
- The formatting toolbar is **off by default** and can be switched on in view options. Selecting text still shows the contextual toolbar.
- With more than one pane, every pane has the same slim header with a close button. A single pane has none.
- When access to an open document ends, it closes in every pane and a message says so (`withoutLostDocuments` in `lib/workspace/operations.ts`). A shared draft whose text is on screen stays open instead ([ADR-49](#adr-49--a-review-reads-only-the-versions-it-needs-and-one-open-review-has-a-limit)).

### Alternatives rejected

- **Remove features to reach a calm screen.** Rejected — the features are used; their placement was the problem.
- **Let several side tools stay open.** Rejected — it brings back the narrow text column and the question of which panel owns the space.
- **Keep the formatting toolbar on.** Rejected as a default — it is a row of controls that the slash menu, Markdown shortcuts and selection toolbar already cover.

### Consequences

- A new side tool is a new tab. A new setting is a row in view options. Neither adds a control to the bar.
- `e2e/quality/measure.mjs` counts the controls at rest and checks every side tool for the shared frame, so a change that breaks this lowers the score.
- The Mac app keeps its own layout.

---

## ADR-51 — Commands are named for what the writer gets

**Status:** Accepted (2026-12-25).

### Context

42 of 106 commands used internal words: toggle, mode, lint, Lab, visualizer, checkpoint, pane, preheader. A plain search such as "shorten" or "word count" found nothing, or put the wrong command first.

### Decision

- A label says what the writer gets: "Write in Markdown", "Save a version…", "Open side by side". A command that opens a question ends in "…". A setting is named for the thing it controls and shows whether it is on.
- The old names stay as search aliases, so nobody has to relearn them.
- Labels name the job, not the technology behind it. **Assist** covers the model-backed tools; the consent dialog still says what is sent and to whom.
- Search ranks the start of a label first, then aliases, then the section name (`lib/keyboard/palette-search.ts`).

### Alternatives rejected

- **Fuzzy matching.** Rejected — it matched scattered letters and put unrelated commands above the right one.
- **Rename the code as well.** Rejected — action ids and settings keys are stored and shared with the Mac app; only the words on screen change.

### Consequences

- The Mac app uses the same names and the same search ranking (`PaletteSearch` in `apple/RectoApp/Sources/PaletteModel.swift`). In both apps, a search that finds only commands that can't run now says why, and offers the command that fixes it.
- The blueprint keeps the architecture terms (pane, mode, checkpoint).
## ADR-53 — Deletion is limited by bytes and ends reviewers' access first

**Status:** Accepted (2026-12-26). Extends [ADR-21](#adr-21--settings-and-workspaces-on-convex-account-deletion) §4 and [ADR-42](#adr-42--the-nightly-sweeps-run-in-bounded-steps-and-delete-only-on-complete-evidence).

### Context

A Convex transaction can read 16 MiB and write 16 MiB, and one row can hold 1 MiB. Deletion counted rows, not bytes: a pass of 64 or 256 large rows went over the limit, failed, and failed the same way each time it ran again. The document or account was then never deleted.

A reviewer kept full access to an account's drafts until the deletion reached the shares, which came after the files.

Comments had no size limit. A reviewer could add enough text to make `listComments` fail for everybody, the owner included.

### Decision

1. **A deletion pass counts bytes** (`convex/purgePass.ts`). It reads rows one at a time and stops when it has read or written 8 MiB, or reached its limit of rows. A delete reads its row again, and that read counts. A pass always deletes at least one row, whatever its size, so it always makes progress.
2. **A stopped deletion starts again.** The server drops a scheduled step that fails, so each hour a job looks for document and account deletions that have not moved for an hour and starts them again. Several deletions start in one run, so one that keeps failing does not hold back the others.
3. **An account deletion ends reviewers' access first.** From the moment the tombstone exists, `findShare` in `convex/review.ts` finds no share of that owner's documents. The first step after the tombstone deletes the shares.
4. **Comments have limits** (`convex/commentLimits.ts`):

   | What | Limit |
   |---|---|
   | One comment | 20,000 characters |
   | The quoted text | 10,000 characters |
   | The text kept before and after the quote | 1,000 characters each |
   | One author on one draft | 2,000 comments, 2 MiB |
   | All reviewers together on one draft | 4,000 comments, 8 MiB |

   A comment over the first three limits is refused with `too_large`, and over the others with `comments_full`. The text stays in its box and the writer sees the reason. The owner and the AI reviewer are judged only by their own total, so reviewers cannot stop the owner from commenting. The AI review adds the comments that fit and counts the others as dropped.
5. **`listComments` stops before it runs out of room.** It reads the newest comments first. Its result has the same shape as before, because Recto for Mac 0.1.9 reads it.
6. **Search vectors are kept once.** An embedding run keeps its result only until the vectors are stored in `docChunks`. The same request after that starts a new attempt.

### Alternatives rejected

- **Fewer rows per pass.** Rejected: only seven 1 MiB rows are safe in one pass, because each is read twice. At that rate, an account with 100,000 small rows needs more than 14,000 passes.
- **`paginate` with `maximumBytesRead`.** Rejected: a Convex function can call `paginate` once, and a pass goes through many tables.
- **Block all of the account's reads.** Rejected for the reason in ADR-21: its own app is still on screen.

### Consequences

- A comment row stored before these limits can be up to 1 MiB. If a draft has more than about 14 MiB of them, the oldest are not listed, and nobody can add a comment, until newer ones are deleted.
- A deletion of large rows takes more passes than before.
- `convex/access.test.ts` lists who can call each public function. It fails when a new public function has no expected answers.

---


## ADR-54 — A reviewer's unsent text stays on the device, and the head never moves to a suggestion

**Status:** Accepted (2026-12-26). Extends [ADR-41](#adr-41--a-stored-draft-is-judged-by-its-place-in-the-undo-tree) to reviewers.

### Context

Three faults broke the promise that suggestions are saved and stay apart from the draft.

- After an undo, the reviewer's client ignored all changes for 200 ms. Words typed in that time stayed on screen, the status said "Saved", and the server never got them.
- After a failed save, the reviewer's text was only in memory. A document switch lost it.
- A click on a suggestion in History moved the draft to it. The owner then wrote on text that nobody had accepted, and other reviewers could not save.

### Decision

1. **The editors decide what is typing.** They do not report text that the app puts in them. The reviewer's history has no timer.
2. **Unsent suggestions use the draft store of ADR-41.** The key is `recto:draft:review:<user id>:<document id>:<tab>`, so each account reads only its own text. A record also holds `suggestedOn`: the stored node under the text, that node's text, the text that the unsent change started from, and the save that has no answer yet. The server returns the id of the reviewer's newest suggestion, so the client can tell if that save arrived. The record goes when the server holds the text on screen. A commenter's page never changes it.
3. **The client sends the text again when the reviewer leaves the document and when they return.** On return, `openSuggestions` in `lib/review/suggestion-drafts.ts` merges the unsent change into the server's text.
   - If both changed the same words, the reviewer's words show on screen, and undo shows the saved version. The reviewer is told. The suggestion stays on its own base, without the owner's newer text, so the owner's review marks the conflict and nothing else.
   - If two drafts from closed tabs conflict, the newest opens. The other stays on the device until the next time the document opens.
4. **If the browser cannot store the text, it stays in memory after a document switch.** The reviewer is told once, and a warning shows before the tab closes. While the document is open, the warning shows until the server holds the text.
5. **The head never moves to a suggestion.** `updateCurrentNodeId` and `commitEdit` refuse it. `updateMarkdown`, `docNodes.append` and the version functions never move the head. A restore of a version makes a new node.
6. **The refusal has the code `too_large`.** Recto for Mac 0.1.9 tries again without end after a code it does not know. After a known final code it stops, but only after `too_large` does it send the next edit. With `invalid_argument` or `unknown_node`, later edits stay on the Mac. A test against the 0.1.9 packages showed this. An older web tab stops, shows the message from the server, and keeps the text.
7. **A draft whose head is already on a suggestion opens as it is.** The owner's next edit is a child of that suggestion. Reviewers can write on it, because it is text that the document showed them. This stays so after the owner writes on. Their branch then starts from that suggestion.
8. **Undo goes to the nearest version that is not a suggestion.** Redo goes past a suggestion to the owner's edit that follows it. The owner's edits that follow one stay in History. The Mac has the same undo, but its redo [stops at a suggestion](../issues/mac-redo-stops-at-a-suggestion.md).
9. **In History, a click on a suggestion shows its text and offers the review.** The row has the label "Suggestion".
10. **An owner's own instruction is not a suggestion.** Its name can start with `review:`, which made an origin such as `ai:review:grammar`. New nodes store it as `ai: review:grammar`. The rule covers every origin that starts with `review:` or `ai:review:`, because the Mac reads each of these as a suggestion.

### Alternatives rejected

- **A new refusal code.** Rejected: Mac 0.1.9 would send the move again without end.
- **Answer `applied: false`.** Rejected: Mac 0.1.9 would show the suggestion while the server stays on another version.
- **Move old heads off suggestions with a migration.** Rejected: the owner may have written on that text since.

### Consequences

- A reviewer who loses access keeps the unsent text on the device, but Recto does not show it unless access returns.
- Suggestions from two open tabs still replace each other: [`../issues/reviewer-suggestions-in-two-tabs.md`](../issues/reviewer-suggestions-in-two-tabs.md).
- On the Mac, History does not say that a suggestion was already accepted or rejected. The review window shows only the suggestions that are still open.
- Nodes stored before this change with an origin such as `ai:review:grammar` still read as suggestions.

## ADR-55 — A failed live query never takes the editor away

**Status:** Accepted (2026-12-26).

### Context

Convex `useQuery` throws when a query fails. One timeout in any live query on the page, such as the list of comments, replaced the editor with the error page.

A test on a local backend showed two more facts:

- The server does not run a failed query again by itself. The query stayed failed for the 12 seconds of the test after its cause was gone. A new subscription got the answer at once.
- Convex shares one subscription between all readers of the same query. A new subscription starts only after every reader lets go.

### Decision

1. **Every live query in the app goes through `useLiveQuery`** (`lib/live-query/`). It returns the last answer and the error as values. `use-history-nodes.ts` reads many ranges at once with `useQueries`, and follows the same rules.
2. **Recto asks again** 1, 3, 7, 11, 19 and 34 seconds after the first failure, then at longer intervals, up to one minute. "Try again" does this at once. For each query, one small state machine (`reask.ts`) owns the timer and the new question:
   - `waiting`: the query failed, and a timer runs until the next question.
   - `asking`: all readers of the query let go. The state machine holds the new subscription and waits for its answer. The Convex client keeps the old failure until then, so a reader that subscribes too early gets the old failure again.
   - `answered`: the readers subscribe again and get the new answer. A good answer ends the state. A new failure starts the next wait.
3. **A failure is "stuck" when a question asked 10 seconds or more after the first failure fails too.** With the times above, that is after about 11 seconds. A shorter outage never takes the document off the screen.
4. **The last answer stays only for the same query and the same arguments.** It is in the memory of the component. Another document, sign-out or a closed panel removes it.
5. **A coded refusal is not a failure.** If the server says that this person may not read the data, the last answer goes at once and Recto does not ask again by itself. The refusal stays in force until the server gives a good answer. "Try again", or a new question that fails in another way, never brings the old answer back. Every live query refuses with a code (`convex/access.test.ts` checks this). An older backend can send a refusal without a code. Recto treats that as a failure: it keeps the last answer and asks again.
6. **An unknown answer is never "empty", "not shared" or "allowed".** The part of the page that needs the answer shows a short error with "Try again". Comments and Assist stay off until the person's access is known. Assist also needs the consent.
7. **Recto does not write over a stored value that it has not read.** Settings and the words of a writing session wait in the browser until the stored ones load. After a refusal, Overflow notes leave the screen and Recto does not send them. Notes that were not sent stay in memory. They come back with access, and Recto then sends them.
8. **A document opens if its own text loads.**
   - If the sharing state is unknown, the list of shared documents gives the role. If that list does not name the document, `documents.get` opens it, and it answers only for the owner. So a reviewer never gets the owner's way of saving.
   - If a list of documents is stuck, the stored panes open without a check. A lost document closes when the lists load.
   - If the text itself is stuck, the error page shows only if no other document was open since that document was opened. In all other cases, its pane shows the error.
   - If the text loaded and its history is stuck, the text stays on screen, read only (ADR-44, rule 6), and a notice gives "Try again". After a refusal, the text goes.
9. **If the stored layout is stuck, Recto opens one pane in its place, for the whole visit.** If the stored layout loads later, nothing on the screen changes. Recto saves nothing until the writer changes the panes, so the stored layout comes back at the next load. A document that Recto or a link opened, or a change of mode, is not a change of panes.

### Alternatives rejected

- **An error boundary around each panel.** Rejected: the queries that broke the page are in the shell and the document host, above the editor.
- **Keep the last answers in a store for the whole app.** Rejected: it could show data after access was removed.
- **Let the readers subscribe again after a fixed time.** Rejected: the Convex client gives the old failure to a new reader until the server answers, and that time is not known.
- **Put the stored layout on the screen when it loads later.** Rejected: the pane gets a new editor, and words typed in the last seconds were lost.

### Consequences

- A new live query must use `useLiveQuery`, not `useQuery`, and must refuse with a code.
- Words typed while the stored count is unread are lost from the count if the tab closes. The text is not affected.
- After rule 9, a writer who opens another document or splits the pane saves these panes over the stored layout.
- Queries that run once, such as the start of a review, already handle their own errors and do not change.

## ADR-22 — Writing check: Harper in a worker, with our own style rules

**Status:** accepted 2026-12-25.

### Context

The writer asked for spelling and grammar checking with the features of Hemingway and Grammarly. Recto had the browser's spelling underline, and four style categories that showed marks without corrections.

### Decision

- **[Harper](https://github.com/automattic/harper) (`harper.js`, Apache-2.0) does spelling, grammar and punctuation.** It is WebAssembly and runs in the browser, so a draft does not leave the device. The slim file is 20 MB, about 8 MB compressed. It loads when the writer first turns on a check.
- **One worker serves all panes** (`lib/proofing/client.ts`) and stops when no pane uses it. If it does not start within 10 s, the main thread runs the style checks in short parts while the page is idle. While Harper loads, the worker sends style results first. Harper checks one draft at a time: a change of English frees an object that a second check would still be using, and that stops Harper.
- **Our rules do style and readability** (`style.ts`, `simpler-wording.ts`, `readability.ts`). A sentence is graded with the Automated Readability Index, in each paragraph on its own. Sentences with fewer than 14 words are never hard.
- **`spellcheck` now means spelling and grammar; `lint` means style and readability.** Both stay off by default.
- **Positions are exact.** Each editor gives the text it wants checked and keeps the map back to its own positions. Rich mode no longer searches the document for the words, which could mark the wrong copy. A correction applies only if the words are unchanged. A correction that only adds text also needs the same next character.
- **A correction never breaks formatting or loses a link.** Harper reads "the \*\*the\*\*" as two words and does not know about the asterisks. `lib/markdown/safe-replacement.ts` changes only the words that differ. It parses the block before and after the change and compares everything except the words: the order of the elements, their addresses and names, and the markup between them. If anything differs, no correction is offered. There is no list of elements that can break, because such a list always missed one. The words of `[a link][]` or `[a link]` are also the name of its definition, so a correction there is not offered in Raw and Vim. Rich mode applies the same narrow change and keeps the style of the replaced words.
- **The check belongs to the editor on screen.** Both editors stay mounted after a mode change, so a change of editor drops the results and starts a new check.
- **Corrections win over style notes** when both cover the same words.
- **Opinionated Harper rules are off:** `UseTitleCase`, `OxfordComma`, `LongSentences`, `DisjointPrefixes` and `Expand*`. They caused most of the false reports over 20,000 words of our own prose.
- **Harper gets 100 plain words before the draft.** Without them, a hyphen in the first words hides repeated words later on. See `docs/issues/harper-repeated-words.md`.
- **The browser's spelling check is the fallback** when Harper cannot load, or when more than 40% of the words are unknown. Harper's `isLikelyEnglish` accepted a French sentence, so we do not use it.
- **Settings that belong to the writer sync** (English, audience, dictionary, checks turned off). Dismissed issues stay on the device.
- **These words belong to one account.** The browser stores the synced settings and the unsent changes under `recto:account-settings:<user id>`, and the dismissed issues under `recto:dismissed-checks:<user id>:<document id>`. The settings that all accounts share (`recto:studio-settings`) never contain the dictionary or the checks turned off. Another account reads other keys, so the order in which tabs load cannot mix them. A tab stores and sends only for the account it loaded, and reloads when the account changes. Account deletion removes that account's keys. After that, `lib/studio/account-storage.ts` refuses every write for the account in this tab and in the other open tabs, so a save that ends late cannot bring the words back. Signing out keeps them, so that a change that was not sent yet is not lost.
- **The dictionary holds 1,500 words or 32 KiB**, whichever is less, so that the settings stay under the 64 KiB limit. The oldest words go first.
- **Meaning-level checks are Lab passes** (`proofread`, `tone`, `metaphors`), behind the same consent as the rest of the Lab.
- **The metaphors pass finds, and the writer judges.** Asked if a metaphor is good, a model tends to agree. So the pass asks small questions in order: what is the feeling of the sentence and which words do not share it, what would literally happen, could it happen, and does the picture still help the reader. The writer always sees the literal picture. The answers and the opinion stay hidden until the writer asks. It stops at each group of metaphors that are read together, because the clash is usually between them.
- **The metaphors pass reads the draft three times at once and joins the results.** One reading found between 3 and 10 of the 10 metaphors listed by hand in one note. Three readings together found all 10 in three trials. A doubt needs most of the readings that judged the group. A phrase that only one reading marked, without a doubt, stays highlighted faintly but gets no stop, and phrases in one sentence share a stop. In 12 live runs on six drafts this cut the stops (from 26 to 18 and from 19 to 12 on the two worst) and lost no highlight. Telling the model to skip literal wording cost real metaphors, so the prompt still says to mark when unsure.
- **Model thinking is off for this pass.** With it on, a 640-word note used the whole output limit and returned nothing. With it off, a reading takes seconds and the clashes are still found.
- **Lab rewrites must not bring in a new metaphor.** The prompts for reviews and alternatives say so.
- **The writing check is a tab of the side panel** (ADR-50). The metaphors pass closes the side panel, and closing the panel does not end the walkthrough, because the writer reads the draft itself.
- **Every mark leads to an action.** Pointing at a mark opens a card with the reason and a fix, and `Suggest a rewrite` for a style note. A click in a hard sentence only places the caret, because a card there would interrupt editing. Turning on a check opens the panel.
- **The panel lists mistakes before style, and a repeated issue once.** Only a repeated mistake can be corrected everywhere at once. A style change depends on its sentence, so the writer goes to each place.
- **Dismissing an issue and turning off a check can be undone** from the toast. The panel can also show dismissed issues again.
- **A repeated correction is one step to undo.** Raw and Vim make all of the changes in one edit.
- **A metaphor flag goes at the end of its text block.** The block is the paragraph, heading, list item text or table cell that holds the last word of the metaphor. The flag names the phrase, so the writer still sees what to rework. A flag beside the phrase was tried first. Links, bold text, entities and table cells each needed their own rule, and each rule had faults. A block of code gets no flag. Raw and Vim check the draft with the real flag before they write it. The review works on canonical Markdown, but Raw and Vim can still show text as it was typed, for example `&rsquo;` or an unpadded table. So every mode finds the block by its letters, and Raw and Vim find each highlight by the letters around it when the two texts differ.
- **A metaphor flag belongs to one stop.** The walkthrough follows the place of each flag. A flag from an earlier run belongs to a stop if it is in the same block and names the same words. A choice applies only to the stop on the screen: if an edit just removed that metaphor, nothing is decided. The choice is saved for that stop, not for the place where the walkthrough is after the flag is written.
- **A finding follows the words of its own paragraph** (`lib/writing/follow.ts`). A flag can make the editor write the paragraph again, with wider table columns or other Markdown marks. If the letters that the reader sees are the same, the finding keeps its place by counting letters. If they changed, it needs the same words with a neighbour that did not change, in the same paragraph. If the number of paragraphs changed too, the finding is removed: a lost finding is better than one on other words.
- **A typing pause does not read the whole draft.** With Metaphors open, the marks come from the characters around each phrase. The full Markdown tree is read only when the writer makes a choice (`readTree` in `lib/markdown/parse.ts` keeps the last one). A test fails if a pause reads more than one passage.
- **The marks of the writing check are hidden while metaphors are marked**, so that the two do not cover the same words.
- **"It was" and "there are" are not marked.** The rule fired on most plain sentences and had no better wording to offer.
- **Each metaphor reading asks for permission before it is sent, and records its own cost.** If the writer withdraws consent, the readings that have not started are not sent. A reading that is already sent still records its cost. The run stays open until every sent reading has ended, and becomes `outcome_unknown` if one of them has no known result, so the same request is never paid for twice (ADR-48). Each reading counts against the request limit.
- **The metaphors result has a size limit.** A group keeps 20 phrases, and the result is cut at 256 KB, or less beside a large draft. The run row also holds the draft, and Convex stores at most 1 MiB in a row.
- **Words that carry meaning are not marked**, such as "only", "probably" and "many". A word such as "particularly" is also not marked after "not", "without" or "no longer", because its removal would change the claim. A test makes sure that the check never offers a wording that it would mark again.
- **A style card says why, with an example.** "Various is vague" left a writer to ask "like what?". Each group of words has its own reason and a short sentence before and after (`lib/proofing/reasons.ts`). The example is fixed text, so it needs no Assist.
- **`Suggest a rewrite` shows whole sentences in the card.** Many style notes have no one-word answer, so a card that only named the problem left all of the work to the writer. Assist gets the draft, the sentence and the problem, and returns up to three sentences. The rewrites run without model thinking: they take about one second, and in six test sentences they were as good as with it. A rewrite that loses a link, a footnote, code or a flag, or that breaks the block, is not shown. With Assist on, a click first looks for an answer for this sentence and problem. Only a new request sends the draft. Pointing at a word, or going through the issues with the arrows, still needs the button. A request that the writer did not press for must not get in the way: it waits a quarter of a second, stops when the card closes, leaves the caret and the focus in the draft, and fails without a message. **It saves nothing**, because a click that saved the draft could move the head under another window that is still typing. It sends the draft only when the text on screen is the saved text, as it is or in normal form. If they differ, the card offers the button. The button first saves what the writer typed in this window, never the words of another one, and then makes the same check. If the texts still differ, a message asks the writer to edit the draft once.
- **Assist reads the text that the writer sees.** Raw and Vim show a draft in normal form, so a draft saved with `*italic*` shows `_italic_`. Every request names the saved text by its hash, and the server checks only that. When the text on screen is another form of it, a Lab request also carries that text (`shown` in `convex/ai/lab.ts`), and Assist reads it and places its answers on it. The server does not check that the two texts match, because the draft belongs to the writer who sends it. An earlier version made the normal form on the server. That ran before the usage limits, and a short, deeply nested draft could stop it. No answer has to move, and nothing is saved before the request. Every later check compares the saved text. A wording that is stored with the normal form does not count as typed text, so it never wins over an edit from another window. Two alternatives were rejected. Saving the normal form first could win over an edit that another window had just saved. Moving the answers from the saved text to the screen lost marks. "Review the whole draft", "Add to search" and "Find related passages" send the saved text itself: the suggestions of a review are stored as changes to it, and each `*` shown as `_` would become a suggestion.
- **The active document keeps answers by sentence and problem** (`recallRewrites` in `lib/writing/use-lab.ts`). At first, any change to the draft lost the suggestions, and the writer had to ask and pay again. Switching documents or turning off Assist clears the answers. Undoing an edit can bring back a sentence whose answer is still in memory. Any change still takes the suggestions out of an open card, but the next click on the marked word shows them at once, with no request. The place is read only at that click, from the mark that was clicked. A card that followed its sentence through edits was tried twice. A mark gets its number from its order in the draft, so after an edit the card could belong to another copy of the sentence, and it replaced that copy. Reading the place at each change also cost 65 ms for each key in a 60 KB draft. A rewrite works only on the exact draft that it was made for, and one that is chosen too late changes and saves nothing.
- **The place of a marked word is found by counting the characters that show** (`rangeIn` in `lib/editor/checks.ts`). The whole text on screen must be the same as the visible text of the Markdown, or there is no rewrite. A caret sentinel was used first. After a reference link it pointed at another paragraph. Reading the place never moves the caret or the selection.
- **A rewrite keeps the markup of its sentence** (`lib/markdown/kept-markup.ts`). Links, images, code, notes, flags and HTML must all be there in the same form. Only the words of a link may change. Outside them, the rewrite may not have more Markdown characters than the sentence had. The check reads only the sentence, so it takes the same time in a long draft.
- **An Assist reply may not bring its own link, image, note or HTML** (`targetKeeper` in `lib/markdown/kept-markup.ts`). An image loads as soon as the draft shows it, so its address could carry the writer's words to another site. A new link definition could change a link outside the selection. The check compares the draft before and after the reply. A label may also not get another address. The first definition of a label is the one that counts, so a rewrite that takes it away could show the address of a later one. A link may go only to an address that the draft already links to, as often as the reply likes, because a selection that cuts a link in two leaves the same address in both halves. Images, definitions, notes and HTML may not occur more often than before. The check reads the changed draft, not the reply alone, because a label such as `[us][bank]` is a link only beside its definition. A rewrite that fails is not used, and the writer can try again. An AI wording that fails is not added to the alternatives. Words, emphasis, lists and code may change, and a link may be dropped. This also refuses a new link that the writer asked for, and new words inside an HTML block. A wording that is already saved in a draft is not checked again.
- **The Mac app puts an Assist reply in the draft with the web code** (`applyRewrite` in `packages/recto-core-js`). A plain replace let a reply with an open code fence or `<!--` hide all the text after the selection. The Mac app sends the selection with its cut marks closed, as the web does, because the splice expects that. If the core refuses a reply or fails, nothing is saved. There is no fallback to a plain replace. Mac alternatives still go into the text as they are written, so `fittingWordings` checks that exact text. It leaves out a wording that adds a link target, an image, a note or HTML, or that changes the place, marks or block of any word outside the selection. So a wording that needs the half of a mark that the selection cuts is also left out.
- **A rewrite must keep body text out of the header** (`startsHeader` in `lib/markdown/normalize.ts`). Preview hides the header. A reply can start one or move its closing `---` down to a later rule. A longer title is safe if the body still starts at the same place relative to the end of the draft. The check rejects a new leading byte order mark and reads the draft again after normalisation. For example, `&#65279;` becomes a byte order mark and `***` becomes `---`. The check strips all leading marks before the next pass because the parser removes only one at a time. A first `---` that nothing closes is a rule, and `parseMarkdown` then reads the draft without the frontmatter parser, which would read lists, quotes and notes below it as plain text.
- **A wording is checked twice, or not at all.** The web tidies a wording when it puts it in, and the Mac puts it in exactly as it is stored, so both results must pass. Both are read beside the selection only, not in the whole draft, because ten wordings near a definition in a long draft froze the page for seconds. The definitions keep their order around the selection, because the first one for a label counts. There is one exception. A definition inside a list or a quotation can run over more than one line, and the check needs a copy of it that stands alone. If the label is used beside the selection or in a wording, and the copy does not give exactly the same identifier, address and title, `surroundingsOf` reads the whole draft. A wording that starts with a letter, a quotation mark or `(` needs no check when its paragraph holds none of the characters that a link, an image, a note, HTML, an escape, an entity or code needs (`harmlessWords`). This shortcut is off when the draft before the selection holds `<script`, `<style`, `<pre`, `<textarea`, `<!` or `<?`. Such HTML can run past a blank line, so the paragraph alone does not show that the selection is inside it. A selection that takes away half of a code fence can still show a link that the draft had as code. That address is the writer's own.
- **An answer that repeats the sentence beside the passage is dropped, not cut.** A cut could stop at an abbreviation and leave half a thought. The request shows the draft with a gap where the passage was, because the model then seldom repeats what is around it. In 210 live requests for each form, the writer got no suggestion once with the gap, and 10 times when the passage was marked in the draft.
- **`Suggest a rewrite` stays visible when Assist is off.** The card then says that Assist is off and offers to turn it on. It was hidden at first, so writers without Assist did not know that rewrites existed.
- **"wellbeing" is accepted.** Harper asks for "well being" in every English except American.
- **A failed check says so** in the status bar and the panel. It never shows zero suggestions.

### Two build faults it depends on

Both came from dependencies, and both stopped the earlier style check in production builds.

- `decode-named-character-reference` resolves to a build that needs `document`, so the worker failed when it started and the checks ran on the main thread. `next.config.ts` gives the worker its own webpack layer that resolves packages with the `worker` condition. Turbopack uses an alias to the DOM-free file.
- The production minifier corrupted the pattern in `adverb-where`, so every style check threw an error. `patches/adverb-where@0.2.6.patch` builds the same pattern another way. Webpack caches packages by version: delete `.next/cache` after you change a patch.

### Alternatives rejected

- **LanguageTool.** It needs a Java server or a paid service, and drafts would leave the device.
- **An AI model for all checks.** It costs money for each pause in typing, is slow, and sends every draft to a third party.
- **The browser's spelling check alone.** It gives no grammar check and no access to its results.
- **`retext-simplify`.** It marked words such as "selection", "type" and "function". A short list of our own replaces it.

### Consequences

- The Mac app does not have this check: [`../issues/mac-writing-check-parity.md`](../issues/mac-writing-check-parity.md).
- There is no plagiarism check and no overall score.

## ADR-56 — The modules of the error page have their own chunk

**Status:** Accepted (2026-12-27).

### Context

`app/error.tsx` and `app/global-error.tsx` are in the first load of each route. Their modules were in a large chunk with the markdown libraries. The error page then stopped loading those libraries, and the modules that stayed were too small for a shared chunk. The build put a copy in the `error`, `global-error` and studio `page` chunks, so `/` downloaded the same code three times.

### Decision

The `errorPage` group in `next.config.ts` puts every first-party module of `app/error` in one chunk, `error-page`, if two or more chunks use it. The group applies only to the client production build. It selects modules by the chunk name `app/error`, so a new import of the error page needs no change.

### Alternatives rejected

- **A lower `splitChunks.minSize`.** It changes the chunks of the whole app.
- **A list of module paths.** A new import of the error page would make copies again, and nothing would show it.
- **A dynamic import in the error pages.** The error page would need one more request at the time when something is already broken.

### Consequences

- If a Next upgrade changes the chunk name `app/error`, the copies come back. The pages still work. Only the download gets larger.
- To check, build with source maps and look for `lib/sync/tab-identity.ts` in more than one chunk of `/`.

## ADR-57 — Closed panels, dialogs and menus load after the editor

**Status:** Accepted (2026-12-27). Extends **ADR-47**.

### Context

The first load of `/` was 549 KB of compressed JavaScript. The target is 450 KB. Every side panel, dialog and menu was in it, although all of them are closed when the page opens. One small schema in `convex/ai/errors.ts` also brought the full `zod` library into the browser.

### Decision

1. **`lib/studio/load.ts` holds three modules:** `studioPanels`, `studioDialogs` and `studioMenus`. Each one is a `lazyModule`. The studio loads all three when the active editor is ready and the browser is idle. A writer who opens one sooner starts the load.
2. **A static import of a panel, dialog or menu puts it back into the first load.** Use `import type` for its types. Add a new one to the `components/studio-*.ts` file it belongs to.
3. **Keys that the writer presses while a dialog loads are dropped.** They do not go into the draft, and the dialog does not get them later. A normal open is too fast to notice this, because the code is already there.
   - `usePendingSurface` moves the focus out of the draft at once and clears the selection there. Chromium puts composed text at the selection, not in the element that has the focus. The hook also stops typing, paste, cut, drop and text from an input method. A key that a writer pastes for a provider must never reach the document history.
   - Escape cancels. When the load ends, is cancelled or fails, the focus goes back to where it was, and then to the dialog if there is one.
   - Only the newest dialog or menu that loads has control. It closes the older one, and it closes itself when a loaded dialog takes the focus. A side panel does not close. It waits and gets control back. The field for a flag note counts as a dialog here.
   - A side panel that arrives while a dialog is open does not take the focus from it (`takeFocusWhenFree`). If the focus has nowhere to go when the dialog closes, the panel takes it then. If the focus goes anywhere else first, the panel stops waiting, so it can never take text that the writer types for the draft.
   - After 400 ms it says "Opening…". If the load fails, it says so, closes, and the next try loads again. A failed load does not change the draft, so a new flag is not added. Escape on a new flag adds it without a note, as it does when the field is open.
4. **The buttons of the menus are in the first load.** `LazyPopover` shows the real button and adds the popover when the writer opens it. While the menu loads, a second click on the button or a click outside it cancels.
5. **A side panel that was open at the last visit keeps its place** while its code loads, so the text does not move.
6. **Code in `convex/` that the browser imports does not use `zod`.** `convex/ai/errors.ts` checks the error data with a type guard.

### Alternatives rejected

- **`next/dynamic`.** It is `React.lazy`, which remembers a failed import. The dialog could not open again until the writer reloads the page, and the failure would replace the studio with the error page. ADR-47 forbids both.
- **Load the whole studio behind the sign-in check.** It makes the first number much smaller, but a signed-in writer needs the same code and would wait for one more request.

### Consequences

- The first load of `/` is 433 KB of compressed JavaScript. About 247 KB of that is shared with `/login`: Next.js, React, Clerk and Convex.
- The Markdown and YAML libraries stay in the first load, because the studio must read a document before it can show it (ADR-47).

### References

- [`02-architecture.md`](./02-architecture.md) §6.3

## ADR-58 — An edit in Rich reads and writes only the blocks it changed

**Status:** Accepted (2026-12-27). Supports **ADR-43** (Rich mode keeps the text it was given).

### Context

After each typing pause, Rich wrote the whole document as Markdown and read it back to check it. Recto then read and wrote the same text again for the canonical form and the word count. One pause in a document of 500 KB blocked the page for up to 700 ms.

The memory also grew with each document that the writer opened. `WorkspaceProvider` made `getDocumentSync` and `getDocumentHistory` as closures. Each one held the render that made it, and that render held the closures of the render before it. After 46 switches the chain was 761 objects deep, and each link held a list of all documents.

### Decision

1. **`changedPassages` in `lib/markdown/changed-passage.ts` finds the text that an edit changed.** The passage starts and ends at a block that no text above or below can join. `readTree`, `normalizeMarkdown` and the Rich serializer read only that passage. The other blocks keep the result they had.
2. **When the passage is not safe to read alone, the whole text is read.** This applies to a passage with a link definition, a passage with `[` in a text that has definitions, a byte order mark, and an opening `---` that no second rule closes.
3. **`createChangeSerializer` writes each Rich block once and keeps the text with the node.** A list and the block after it are written together, because the bullet of a list depends on the list before it.
4. **`keepSourceOfEditedDocuments` replaces Milkdown's `documentSerializerCtx`.** It makes the same choices as Milkdown 7.25, and it uses Milkdown's `preserveSource`. Only the reads and the writes are shorter.
5. **The readers of a document come from `DocumentStore`, not from a closure in the provider.** The production build moves small functions into the provider, so the chain appears only there.

### Alternatives rejected

- **A worker for the whole read.** The document must be copied to the worker, and a switch of mode or a save still has to wait for the result.
- **A longer pause before the read.** The page would block as long as before, only less often.
- **No check of the written text.** The check is what stops Rich from saving a block that reads differently.

### Consequences

- Random edits compare each result with a read and a write of the whole text: `lib/markdown/changed-passage.test.ts` and `lib/editor/milkdown/kept-source.test.ts`.
- **A Milkdown upgrade needs a look at its document serializer.** If its choices change, `kept-source.test.ts` fails.
- One list or code block that is as long as the document still costs a whole read.
- No unit test covers the memory chain, because it needs the production build. To check it, switch documents 100 times or more and compare the heap after each 25.

## ADR-59 — AI review edits are checked by the Markdown parser at generation time and at accept time

**Status:** Accepted (2026-12-27).

### Context

A review branch can look harmless as a whole while a partial hunk selection or a three-way merge activates a link, an image, raw HTML, broken YAML frontmatter, or an unclosed code fence. Trying to predict every partial hunk combination at generation time with static regex heuristics both missed real multi-edit bypasses and dropped ordinary prose rewrites over eight hunks.

### Decision

1. **Generation time (`applyGuardedEdits` in `lib/ai/guarded-edits.ts`).** Both `ai/review.run` and `applyEdits` run every suggestion through the real Markdown parser (`bodyOf(readTree(markdown), markdown)`):
   - Parse the source document and collect both all-node targets (matching Rich, including unreferenced footnote definitions) and preview-reachable targets (main body plus footnote definitions resolved globally by first definition and followed transitively through footnote references), plus link-definition addresses, once per run.
   - Check each edit alone through `spliceMarkdown`, local target and address preservation (written and normalized), and frontmatter/header validity (including repeated-normalization checks via `startsHeader`).
   - Check the surviving edits together for all-node and preview-reachable target and definition-address preservation (written and normalized), frontmatter validity and repeated-normalization header checks, untouched body tree positions (`firstMoved`), and CommonMark/GFM fence-closure token checks (`micromark` `codeFencedFenceSequence` parsed over the full document with the matching YAML or body parser, keeping any pre-existing open fence in its container type path at its mapped line start and before the refined word-level boundary of text originally after it).
   - Drop edits that move untouched text or introduce new targets by location, retrying edits that only touched pre-existing target occurrences before falling back to halving.
2. **Accept time (`ai/review:acceptBranch` and `ai/review:acceptHunks` in `convex/ai/review.ts`).** Both actions run in the Node runtime (`"use node"`, 512 MiB heap) with a zero-TOCTOU sequence:
   - Read the owner's current text, head ids, timestamp, and exact merged markdown through an internal query (`review:prepareAcceptBranch` / `review:prepareAcceptHunks`) using the same merge and conflict logic as `review:accept*`.
   - Validate the exact `merged` string against `ownerBase` with `isSafeReviewAccept`: written and normalized all-node and preview-reachable target and link-definition address preservation, valid frontmatter boundaries and repeated-normalization checks (`startsHeader`) with no metadata leak or swallowed body prose, and full-document `micromark` fence-closure checks ensuring any pre-existing open fence stays in its container type path and does not cross the refined boundary of text originally after it. Refuse with `ConvexError` (`review_unsafe_edit`) if any check fails.
   - Commit through an atomic internal mutation (`review:commitAcceptBranch` / `review:commitAcceptHunks`) that recomputes `merged` and verifies that owner head, branch head, owner `updatedAt`, and `merged` all match identically.
3. **Direct mutation guard (`convex/review.ts`).** On AI review branches (`reviewerUserId === "ai-reviewer"`), direct `review:acceptBranch` and `review:acceptHunks` refuse every non-empty acceptance (whole or partial, diverged or not) with `review_validation_required` and a plain message telling the writer to update Recto or open the review on the web. Human review branches and empty/no-op selections are unchanged. Web (`components/review/review-surface.tsx`) and Mac (`ReviewSurfaceModel.swift`) route AI review branch accepts to `ai/review:acceptBranch` and `ai/review:acceptHunks`.

### Alternatives rejected

- **Static regex heuristics and per-edit partial-hunk enumeration.** Rejected: regex truncation and multi-edit combinations still bypassed partial acceptance, while an 8-hunk cap dropped legitimate prose rewrites.
- **Parse Markdown inside `review:acceptHunks` mutation.** Rejected: Convex mutations have 1 second and 64 MiB, which cannot parse a large draft.
- **Allow direct `review:acceptBranch` on unmodified AI branches without accept-time validation.** Rejected: branches written by legacy paths or opened before a guard update lack server-side validation proof tied to the current guard.
- **Check only the combined branch at generation time.** Rejected: partial acceptance or a diverged 3-way merge can create a text that generation never produced.

### Consequences

- Ordinary prose rewrites with links, colons, slashes, ampersands, inline code, valid list-item fence indentation, and 9+ word hunks apply and accept cleanly.
- Every non-empty AI review acceptance (whole branch, partial hunk selection, or diverged 3-way merge) is validated in Node against the exact merged Markdown before commit, checking all-node and preview-reachable targets, link-definition addresses, frontmatter boundaries and repeated normalization, and container-bounded fence closure.
- Older Mac clients that call `review:acceptBranch` or `review:acceptHunks` directly on an AI branch receive `review_validation_required` and are prompted to update Recto or open the review on the web.
