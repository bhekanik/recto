import {
	codeBlockSchema,
	commonmark,
	remarkMarker,
} from "@milkdown/preset-commonmark";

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

export const canonicalCommonmark = [
	...commonmark.filter((plugin) => !remarkMarker.includes(plugin)),
	...codeBlockWithMeta,
];
