# `bun audit` still reports the `zod` 3 pin

Status: open. Not reachable with hostile input today.

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) says that an array schema without a length limit can use all memory on a large invalid array. It covers every `zod` below 4.6.6. No 3.x release has the fix, so `zod@3.25.76` stays until the app moves to `zod` 4.

The app has one `zod` array schema, `embeddingReplaySchema` in `convex/ai/embed.ts`. It uses the v3 API and reads only output that the app stored itself. `lib/ai` uses `zod/v4-mini` and has no array schema.

Before you add an array schema for input from a client or a provider, give it a length limit.

Close this when `package.json` asks for `zod` 4.6.6 or later.
