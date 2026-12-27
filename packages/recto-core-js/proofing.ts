import { createBinaryModuleFromUrl } from "harper.js";
import { splitFrontmatter } from "@/lib/markdown/frontmatter";
import { runStyle, toResult } from "@/lib/proofing/check";
import { createProofreader } from "@/lib/proofing/harper";
import {
	CATEGORY_LABELS,
	fixLabel,
	gradeSummary,
	ruleLabel,
} from "@/lib/proofing/labels";
import type { CheckOptions, CorrectnessEngine } from "@/lib/proofing/types";
import { resolveDocumentLanguage } from "@/lib/proofing/variety";

declare const wasm: string;
const binary = createBinaryModuleFromUrl(
	`data:application/wasm;base64,${wasm}`,
	"slim",
);
let reader: Awaited<ReturnType<typeof createProofreader>> | undefined;
let queue = Promise.resolve();

async function check(markdown: string, options: CheckOptions) {
	const resolved = resolveDocumentLanguage(
		splitFrontmatter(markdown).meta.lang,
		options.variety,
	);
	options.variety = resolved.variety;
	const style = await runStyle(markdown, options);
	let engine: CorrectnessEngine;
	if (resolved.isOtherLanguage) {
		engine = { state: "not-english", issues: [] };
	} else {
		try {
			reader ??= await createProofreader(binary);
			engine = await reader.proofread(markdown, options);
		} catch {
			reader = undefined;
			engine = { state: "unavailable", issues: [] };
		}
	}
	const result = toResult(markdown, options, style, engine);
	return JSON.stringify({
		...result,
		summary: result.stats && gradeSummary(result.stats),
		issues: result.issues.map((issue) => ({
			...issue,
			label: CATEGORY_LABELS[issue.category],
			ruleLabel: ruleLabel(issue.rule),
			fixes: issue.fixes.map((fix) => ({
				...(fix.edit ?? fix),
				label: fixLabel(fix),
				suggestion: fix.text,
			})),
		})),
	});
}

Object.assign(globalThis, {
	checkWriting(markdown: string, options: CheckOptions) {
		const turn = queue.then(() => check(markdown, options));
		queue = turn.then(
			() => {},
			() => {},
		);
		return turn;
	},
});
