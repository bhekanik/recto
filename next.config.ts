import path from "node:path";
import type { NextConfig } from "next";

const SECURITY_HEADERS = [
	{
		key: "Content-Security-Policy",
		value:
			"frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
	},
	{ key: "X-Content-Type-Options", value: "nosniff" },
	{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const LINT_WORKER = path.join(process.cwd(), "lib/lint/worker.ts");

const nextConfig: NextConfig = {
	reactStrictMode: true,
	turbopack: {
		resolveAlias: {
			"decode-named-character-reference":
				"./node_modules/decode-named-character-reference/index.js",
		},
	},
	webpack: (config) => {
		config.module.rules.push(
			{ test: LINT_WORKER, layer: "lint-worker" },
			{
				issuerLayer: "lint-worker",
				resolve: { conditionNames: ["worker", "..."] },
			},
		);
		return config;
	},
	headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
};

export default nextConfig;
