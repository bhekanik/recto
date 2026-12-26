# Turbopack rejected a generated Google font query

Status: production builds use Webpack to avoid the observed parser failure. The likely trigger is known (see "Google sometimes returns addresses with no file extension"). No Turbopack build has been run against it.

At source `fb3daa3eb35e1e6fb1e377da7f1a64b1b0702c43`, [CI run 37241765486](https://github.com/bhekanik/recto/actions/runs/37241765486) passed typing, formatting and 1,219 JavaScript tests, then failed the Next 16.2.7 production build. `NextFontGoogleFontFileReplacer` reported `next/font/google queries have exactly one entry`. The diagnostic truncated the generated Source Serif 4 URL.

The [pinned Turbopack implementation](https://github.com/vercel/next.js/blob/v16.2.7/crates/next-core/src/next_font/google/mod.rs) rejects a query with other than one parsed entry before downloading the font file. A fresh Google stylesheet fetched with Next's user agent did not expose nested query parameters, so that check did not establish a trigger.

`bun run build` selects the [supported Webpack build](https://nextjs.org/docs/app/guides/upgrading/version-16#opting-out-of-turbopack). Its [font loader](https://github.com/vercel/next.js/blob/v16.2.7/packages/font/src/google/loader.ts) downloads the extracted URLs directly and emits font assets without that Rust query parser. Existing font choices and development commands stay the same.

## Google sometimes returns addresses with no file extension

Google Fonts sometimes returns a stylesheet with addresses such as `https://fonts.gstatic.com/l/font?kit=...&skey=...&v=v9`. One of 24 identical requests for Figtree on 2026-12-25 did so.

- **Webpack build, Next 16.2.7:** the font loader reads the extension from the end of the address and fails with `Cannot read properties of null (reading '1')`. This made CI and release builds fail at random.
- **Webpack build, Next 16.4.5:** the loader takes the extension from the path, then from the CSS `format()`, then uses `woff2`. With one mocked stylesheet of this shape (`NEXT_FONT_GOOGLE_MOCKED_RESPONSES`), the 16.2.7 loader fails and the 16.4.5 loader emits a `woff2` file.
- **Turbopack:** these addresses have three query entries, which matches `queries have exactly one entry`. This is likely the cause of the failure above, but no Turbopack build has confirmed it.

Before restoring Turbopack production builds, run one against a mocked stylesheet of this shape, and verify a corrected Next version with a production build and rendered-font check.
