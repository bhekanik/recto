# The minifier broke the style check in production builds

Status: worked around with a patch. The first clean deploy is live.

`adverb-where@0.2.6` builds a regular expression from a template that the production minifier rewrites incorrectly. The style check then threw in every production build and showed "0 style marks" for any text. Development builds were fine, so no test caught it.

`patches/adverb-where@0.2.6.patch` changes the expression to a form the minifier keeps. `e2e/quality/measure.mjs` now checks that a wordy draft gets marks in a production build.

Webpack keys its cache of `node_modules` by package version, and the patch does not change the version. A build that reuses a `.next/cache` from before the patch therefore keeps the broken copy. If you change the patch again, build once without `.next/cache`.

The release of `a97e2f8` on 25 December 2026 was built with a clean cache. The JavaScript served from production contains the patched expression. The check has not been run in a signed-in production session.

Close this when `adverb-where` is fixed upstream or replaced.
