import path from "node:path";
import type { NextConfig } from "next";

const isomorphicCharacterReferences =
	"./node_modules/decode-named-character-reference/index.js";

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
};

export default nextConfig;
