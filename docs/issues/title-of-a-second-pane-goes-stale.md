# A new title is lost when the writer edits the subtitle in another pane

Status: open. Found on `f3f67c2a`.

1. Open one document in two Rich text panes.
2. Change the title in pane 2. The document saves it.
3. Pane 1 still shows the old title, also after the writer leaves the title field.
4. Change the subtitle in pane 1. The document now has the old title again.

`handleEditorMeta` in `components/workspace/pane-editor.tsx` ignores the title that arrives while any title field on the page has the focus. It must look only at the fields of its own pane. Pane 1 then follows pane 2, and the field that the writer is in still keeps what they typed.

Close this when a test in `components/workspace/live-panes.test.tsx` does these steps and the new title stays.
