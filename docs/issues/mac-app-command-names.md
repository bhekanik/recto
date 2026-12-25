# The Mac app still uses the old command names

Status: open.

The web app renamed its commands to plain words ([ADR-51](../blueprint/14-tech-decisions.md#adr-51--commands-are-named-for-what-the-writer-gets)). The Mac app was not changed, so the same action has two names: `Toggle Overflow` on the Mac and `Overflow` on the web, `Alternatives for selection` and `Try other wordings`, `Suggest with AI` and `Suggest wordings`.

The how-to guides give both names until this is settled.

Close this when the Mac command palette and Review menu use the names in `lib/keyboard/actions.ts`, or when a decision records why they differ.
