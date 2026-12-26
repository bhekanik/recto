# The Mac app does not have the web writing check

Status: open.

The web app checks spelling, grammar, style and readability with Harper and its own rules ([ADR-22](../blueprint/14-tech-decisions.md)). The Mac app does not use them. It has:

- the macOS spelling and grammar check, from the `spellcheck` setting
- four style categories from `lib/lint/analyze.ts`, without corrections

The Mac app also ignores four synced settings: `englishVariety`, `readingAudience`, `dictionary` and `checksOff`. A word added on the web is still marked on the Mac. The Lab passes `proofread`, `tone` and `metaphors` are on the web only.

Next step: decide if the Mac app links the Harper Rust library, or keeps the macOS check and reads the dictionary setting. `lib/proofing/readability.ts`, `style.ts` and `simpler-wording.ts` have no browser dependency, so `packages/recto-core-js` can export them.
