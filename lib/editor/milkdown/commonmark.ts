import {
	codeBlockSchema,
	commonmark,
	imageAttr,
	imageSchema,
	linkAttr,
	linkSchema,
	remarkMarker,
} from "@milkdown/preset-commonmark";

import { isLiveImage, isLiveLink } from "./outside-content";

const codeBlockWithMeta = codeBlockSchema.extendSchema((previous) => (ctx) => {
	const schema = previous(ctx);
	return {
		...schema,
		attrs: { ...schema.attrs, meta: { default: null } },
		parseMarkdown: {
			...schema.parseMarkdown,
			runner: (state, node, type) => {
				state.openNode(type, {
					language: node.lang ?? "",
					meta: node.meta ?? null,
				});
				if (typeof node.value === "string" && node.value)
					state.addText(node.value);
				state.closeNode();
			},
		},
		toMarkdown: {
			...schema.toMarkdown,
			runner: (state, node) => {
				state.addNode("code", undefined, node.textContent, {
					lang: node.attrs.language,
					meta: node.attrs.meta,
				});
			},
		},
	};
});

const linkWithSafeHref = linkSchema.extendSchema((previous) => (ctx) => ({
	...previous(ctx),
	toDOM: (mark) => [
		"a",
		{
			...ctx.get(linkAttr.key)(mark),
			...mark.attrs,
			href: isLiveLink(mark.attrs.href) ? mark.attrs.href : null,
		},
	],
}));

const imageWithSafeSrc = imageSchema.extendSchema((previous) => (ctx) => ({
	...previous(ctx),
	toDOM: (node) => [
		"img",
		{
			...ctx.get(imageAttr.key)(node),
			...node.attrs,
			src: isLiveImage(node.attrs.src) ? node.attrs.src : null,
		},
	],
}));

export const canonicalCommonmark = [
	...commonmark.filter((plugin) => !remarkMarker.includes(plugin)),
	...codeBlockWithMeta,
	...linkWithSafeHref,
	...imageWithSafeSrc,
];
