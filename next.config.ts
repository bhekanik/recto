import path from "node:path";
import type { NextConfig } from "next";

const CONTENT_POLICY =
	"frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

const SECURITY_HEADERS = [
	{
		key: "Content-Security-Policy",
		value: CONTENT_POLICY,
	},
	{ key: "X-Content-Type-Options", value: "nosniff" },
	{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const CHECK_WORKER = path.join(process.cwd(), "lib/proofing/worker.ts");

type BuildModule = { nameForCondition(): string | null };
type BuildChunks = {
	chunkGraph: { getModuleChunks(module: BuildModule): { name?: string }[] };
};

const errorPageChunk = {
	name: "error-page",
	chunks: "all",
	minChunks: 2,
	enforce: true,
	test: (module: BuildModule, { chunkGraph }: BuildChunks) =>
		!module.nameForCondition()?.includes("node_modules") &&
		chunkGraph
			.getModuleChunks(module)
			.some((chunk) => chunk.name === "app/error"),
};

const nextConfig: NextConfig = {
	reactStrictMode: true,
	turbopack: {
		resolveAlias: {
			"decode-named-character-reference":
				"./node_modules/decode-named-character-reference/index.js",
		},
	},
	webpack: (config, { dev, isServer }) => {
		config.module.rules.push(
			{ test: CHECK_WORKER, layer: "check-worker" },
			{
				issuerLayer: "check-worker",
				resolve: { conditionNames: ["worker", "..."] },
			},
		);
		if (!dev && !isServer) {
			config.optimization.splitChunks.cacheGroups.errorPage = errorPageChunk;
		}
		return config;
	},
	headers: async () => [
		{ source: "/:path*", headers: SECURITY_HEADERS },
		{
			source: "/local",
			headers: [
				{
					key: "Content-Security-Policy",
					value:
						CONTENT_POLICY +
						"; img-src 'self' data: blob:; media-src data: blob:; frame-src 'none'",
				},
			],
		},
	],
};

export default nextConfig;
