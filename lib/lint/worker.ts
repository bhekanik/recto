/// <reference lib="webworker" />
import { analyze } from "./analyze";
import type { LintIssue, LintOptions } from "./types";

type LintRequest = { id: number; text: string; options: LintOptions };
export type LintResponse =
	| { id: number; issues: LintIssue[] }
	| { id: number; failed: true };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<LintRequest>) => {
	const { id, text, options } = event.data;
	let response: LintResponse;
	try {
		response = { id, issues: await analyze(text, options) };
	} catch (error) {
		console.error("Style check failed", error);
		response = { id, failed: true };
	}
	ctx.postMessage(response);
};
