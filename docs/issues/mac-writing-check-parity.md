# Mac uses the web writing checker offline

Status: implemented for local checks. Verify settings sync and Lab passes in the combined Mac build.

[Writing check on Mac](../how-to/check-spelling-grammar-and-style.md) uses the same Harper binary, rules, readability scores and Markdown corrections as the web. The app runs the bundled JavaScript and WebAssembly in a nonpersistent WebKit view. The checker receives text as data and can only fetch data URLs.

Run `apple/scripts/copy-js-bundles.sh` before building the app. Run `swift test --package-path apple/Packages/RectoCoreJS --filter offlineProofing` to check the packaged engine. The app tests in `ProseLintingTests` cover editor marks, navigation, corrections and undo.

The settings sync work owns persistence for `englishVariety`, `readingAudience`, `dictionary` and `checksOff`. The Lab work owns the editorial passes. The local checker does not request a rewrite or send text to Assist.
