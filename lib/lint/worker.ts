/// <reference lib="webworker" />
import { analyze } from "./analyze";
import type { LintWorkerMessage, LintWorkerRequest } from "./types";

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (message: LintWorkerMessage) => ctx.postMessage(message);

ctx.onmessage = async (event: MessageEvent<LintWorkerRequest>) => {
	const { id, text, options } = event.data;
	try {
		post({ type: "issues", id, issues: await analyze(text, options) });
	} catch (error) {
		console.error("Style check failed", error);
		post({ type: "failed", id });
	}
};
post({ type: "started" });
