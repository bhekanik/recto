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

const RASTER_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif)[;,]/i;

export function isSafeImageUrl(url: string, base: string): boolean {
	try {
		const { href, protocol, origin } = new URL(url, base);
		if (protocol === "blob:") return origin === new URL(base).origin;
		return (
			protocol === "http:" ||
			protocol === "https:" ||
			RASTER_DATA_URL.test(href)
		);
	} catch {
		return false;
	}
}

export function isSafeLinkUrl(url: string, base: string): boolean {
	try {
		return LINK_PROTOCOLS.includes(new URL(url, base).protocol.slice(0, -1));
	} catch {
		return false;
	}
}
