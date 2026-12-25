import { defaultSchema, type Options } from "rehype-sanitize";

const LINK_PROTOCOLS = [
	"http",
	"https",
	"mailto",
	"tel",
	"irc",
	"ircs",
	"xmpp",
];

export const EXPORT_SANITIZE_SCHEMA: Options = {
	...defaultSchema,
	clobber: [],
	protocols: {
		...defaultSchema.protocols,
		href: LINK_PROTOCOLS,
		src: ["http", "https", "data"],
	},
};

export function isSafeLinkUrl(url: string, base: string): boolean {
	try {
		return LINK_PROTOCOLS.includes(new URL(url, base).protocol.slice(0, -1));
	} catch {
		return false;
	}
}
