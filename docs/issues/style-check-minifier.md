# The minifier broke the style check in production builds

Status: worked around with a patch. The first deploy needs a clean build cache.

`adverb-where@0.2.6` builds a regular expression from a template that the production minifier rewrites incorrectly. The style check then threw in every production build and showed "0 style marks" for any text. Development builds were fine, so no test caught it.

`patches/adverb-where@0.2.6.patch` changes the expression to a form the minifier keeps. `e2e/quality/measure.mjs` now checks that a wordy draft gets marks in a production build.

Webpack keys its cache of `node_modules` by package version, and the patch does not change the version. A build that reuses an older `.next/cache` therefore keeps the broken copy. **Build the first deploy after this change without `.next/cache`.**

Close this when the first clean deploy is confirmed and `adverb-where` is fixed upstream or replaced.
