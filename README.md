# Recto

Writing studio — canonical Markdown, four lenses, branching undo.

**Live:** [writer.bhekani.com](https://writer.bhekani.com)

**Mac app:** [download the latest release](https://github.com/bhekanik/recto/releases/latest/download/Recto.dmg) (macOS 26.2 or later, Apple silicon). If your copy predates 0.1.17, install the download once. Recto checks for updates automatically. Choose **Recto → Check for Updates…** to check now, or turn on **Install updates automatically** in **Settings → General** to install updates when you quit.

Publish a Mac release from a clean checkout of `main`:

```bash
export SPARKLE_BIN=/absolute/path/to/sparkle-2.11.1/bin
export RECTO_CONVEX_URL=https://careful-capybara-416.convex.cloud
export RECTO_CLERK_PUBLISHABLE_KEY=pk_live_...
export RECTO_WEB_URL=https://writer.bhekani.com
apple/scripts/release-mac.sh 0.1.24
```

The signing Mac needs the Developer ID Application certificate for team `WAVMJLFY95`, the `recto-notary` Keychain profile, and the `com.bhekani.recto` Sparkle key in Keychain. Keep a secure backup of the Sparkle key. Publish the signed `appcast.xml` and `Recto.dmg` together on every release, because the app reads the feed from GitHub's latest release. On macOS 27, if `hdiutil create` fails with `No child processes`, package the stapled app directory with `diskutil image create from --volumeName Recto --format UDZO <stage> <dmg>` before signing and notarizing the disk image.

On the web, [edit a local Markdown file](docs/how-to/edit-a-local-markdown-file.md), [check spelling, grammar and style](docs/how-to/check-spelling-grammar-and-style.md), [compare wordings](docs/how-to/compare-wordings-with-alternatives.md) or [review metaphors](docs/how-to/trim-a-draft-in-the-lab.md#judge-the-metaphors).

## Stack

Next.js 16 + Convex + Clerk auth, with rich (Milkdown), raw/Vim (CodeMirror), and
preview lenses over one canonical Markdown document, debounced cloud sync.

```bash
bun install
bun run dev          # Convex + Next.js — http://localhost:3000

bun run test         # vitest + Phase 0 spike tests
bun run typecheck
bun run biome
```

If `convex dev` asks to link the anonymous deployment, answer **Y** (or run `bun run convex:configure` — see below).

Use `bun run convex:dev` separately only when you need Convex without Next.js.

### Link to your Convex account

Already linked? `.env.local` should have `CONVEX_DEPLOYMENT=dev:…` and `*.convex.cloud` URLs.

To (re)configure:

```bash
bun run convex:configure
```

Dashboard: [dashboard.convex.dev/t/bhekani-khumalo/recto](https://dashboard.convex.dev/t/bhekani-khumalo/recto)

First visit: sign in at `/login` (Clerk), then create a document from the empty state.

Env (`.env.local`):

- `NEXT_PUBLIC_CONVEX_URL` / `NEXT_PUBLIC_CONVEX_SITE_URL` (from `convex dev`)
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` (from `clerk env pull`)
- `NEXT_PUBLIC_CLERK_SIGN_IN_URL=/login`

Convex needs the Clerk issuer to verify JWTs (the `convex` JWT template):
`bunx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-instance>.clerk.accounts.dev`.

## Run signed-in browser tests

Use a development Clerk instance with a `convex` JWT template and a development Convex deployment. Set the keys and issuer above. Playwright reuses a server on `localhost:3000` if one is already running. Check which deployment it uses first. Keep the account `recto-e2e+clerk_test@example.com` for tests only. [Test cleanup](e2e/support/helpers.ts) deletes test documents and can also delete any document named `Untitled` in that account.

```bash
bunx playwright install chromium
bun run test:e2e
```

In [GitHub Actions](.github/workflows/ci.yml), open the `e2e` job and read the Playwright summary. This job can fail without blocking a merge. Each run starts its own Convex backend. The repository secrets `CLERK_PUBLISHABLE_KEY_CI` and `CLERK_SECRET_KEY_CI` must come from the same **Recto tests** Clerk app. If the first code push fails on `CLERK_JWT_ISSUER_DOMAIN`, check that the setup step set the issuer on that backend before the push.

GitHub skips the [live Assist test](e2e/ai-accept-reject.spec.ts) because it has no OpenRouter key. A passing sign-in test confirms access to the studio. It tells you nothing about the quality of a rewrite.

## Deployment

Hosted on Vercel (team Planetary Escape) at `writer.bhekani.com`, with Convex production (`careful-capybara-416`) and Clerk production auth. `recto-dusky.vercel.app` redirects to `writer.bhekani.com` with HTTP 308.

A merge to `main` does not deploy. The maintainer builds and releases Convex and the web app by hand from a clean checkout of `main`. Production env vars (Convex URL, Clerk keys, deploy key) live in the Vercel project settings.
Every push to `main` and every PR runs the CI gate (`typecheck`, `biome`, `test`, and `build`) via GitHub Actions ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml)).

Deploy Convex first when `convex/` changed (check the plan with `--dry-run` first):

```bash
bunx convex deploy --dry-run
bunx convex deploy
```

Build and deploy the web app prebuilt so Vercel does not run a remote build:

```bash
vercel pull --yes --environment=production
printf '{"buildCommand":"bun run build"}\n' > /tmp/recto-vercel-local.json
vercel build --prod --local-config /tmp/recto-vercel-local.json
vercel deploy --prebuilt --prod
```

Use the temporary local config because `vercel.json` runs `npx convex deploy` inside `buildCommand` on production. Running Convex separately lets you verify the backend before you publish the web build.

### Production env (Convex deployment)

The Convex **production deployment** has its own env, distinct from the Vercel
project env. These must be set there via `bunx convex env set <NAME> <value> --prod`:

- `OPENROUTER_API_KEY` — the daily re-embed sweep (`convex/crons.ts` →
  `embeddings.reindexSweep`) embeds directly from Convex; without it the sweep
  skips silently and "related passages" go stale
- `AI_CREDENTIAL_KEY` — encrypts the OpenRouter keys that writers save
  (`convex/ai/crypto.ts`). It is 32 random bytes in base64. Without it, nobody can
  save a key. If it changes, writers must add their keys again
- `CLERK_JWT_ISSUER_DOMAIN`: Convex-side JWT verification (`convex/auth.config.ts`). Production uses `https://clerk.writer.bhekani.com`.
- `CLERK_SECRET_KEY`: backend Clerk API verification.

Check presence with `bunx convex env list --prod` (verified on 2026-12-27 after the production Clerk cutover to `writer.bhekani.com`).
The `staleCount` in the `embeddingHealthState` table shows if the sweep ever
degrades. Read it in the Convex dashboard: no public function returns it.

## Phase 0 spikes

Throwaway spikes in [`spikes/`](./spikes/) — still runnable:

```bash
bun run dev:bridge   # Spike A harness — http://localhost:5173
```

Blueprint: [`docs/blueprint/README.md`](./docs/blueprint/README.md)  
Plan: [`docs/plan/README.md`](./docs/plan/README.md)

## License

Recto is free software under the [GNU Affero General Public License v3.0](LICENSE): you may use, change and share it, and if you run a modified version for others over a network, you must offer them its source.
