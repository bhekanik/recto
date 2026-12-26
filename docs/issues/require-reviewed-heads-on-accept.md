# Old Mac builds can still accept text the owner did not see

Status: open. The Mac app sends `reviewed` on `main`; waiting for its release and for older builds to go out of use.

`review.getBranchDiff` returns `reviewed`, and `review.acceptBranch` and `review.acceptHunks` refuse when it no longer matches (ADR-40). The argument is optional, because Recto for Mac 0.1.9 and earlier call both accepts without it and the backend deploys before those users update.

A call without `reviewed` still merges, still requires an open branch and still refuses conflicts. It does not detect a suggestion or an owner edit that arrived after the diff was drawn. `acceptHunks` is the worse case: a hunk index chosen on the old diff can name a different change in the new one.

## To close

1. Release the Mac build that sends `reviewed` with both accepts (`ReviewSurfaceModel.accept`).
2. Confirm that older builds are no longer in use.
3. Make `reviewed` required in both mutations in `convex/review.ts`, and add a test that a call without it is refused.
