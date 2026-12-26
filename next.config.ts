import path from "node:path";
import type { NextConfig } from "next";

const isomorphicCharacterReferences =
	"./node_modules/decode-named-character-reference/index.js";

const SECURITY_HEADERS = [
	{
		key: "Content-Security-Policy",
		value:
			"frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
	},
	{ key: "X-Content-Type-Options", value: "nosniff" },
	{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
	reactStrictMode: true,
	turbopack: {
		resolveAlias: {
			"decode-named-character-reference": isomorphicCharacterReferences,
		},
	},
	webpack: (config) => {
		config.resolve.alias = {
			...config.resolve.alias,
			"decode-named-character-reference$": path.resolve(
				process.cwd(),
				isomorphicCharacterReferences,
			),
		};
		return config;
	},
	headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
};

export default nextConfig;
