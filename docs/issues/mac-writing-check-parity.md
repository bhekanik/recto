# Mac uses the web writing checker offline

Status: resolved in PR #216 (Mac 0.1.18, `2f973a6d`). Local checks, synced preferences (`englishVariety`, `readingAudience`, `dictionary`, `checksOff`), and all Lab editorial passes shipped and passed verification.

[Writing check on Mac](../how-to/check-spelling-grammar-and-style.md) uses the same Harper binary, rules, readability scores and Markdown corrections as the web. The app runs the bundled JavaScript and WebAssembly in a nonpersistent WebKit view. The checker receives text as data and can only fetch data URLs.

Run `apple/scripts/copy-js-bundles.sh` before building the app. Run `swift test --package-path apple/Packages/RectoCoreJS --filter offlineProofing` to check the packaged engine. The app tests in `ProseLintingTests` cover editor marks, navigation, corrections and undo.

Signed-out writers persist `englishVariety`, `readingAudience`, `dictionary` and `checksOff` in local `UserDefaults`, while signed-in accounts isolate and sync them through `StudioSettingsSync`. The Lab work owns the editorial passes. The local checker does not request a rewrite or send text to Assist.
