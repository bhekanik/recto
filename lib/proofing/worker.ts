/// <reference lib="webworker" />
import { createBinaryModuleFromUrl } from "harper.js";
import { slimBinary } from "harper.js/slimBinary";

import { runStyle, toResult } from "./check";
import { createProofreader, type Proofreader } from "./harper";
import type { CheckOptions, CheckResult, CorrectnessEngine } from "./types";

export type CheckRequest = {
	id: number;
	markdown: string;
	options: CheckOptions;
};
export type CheckResponse =
	| { type: "started" }
	| { type: "result"; id: number; result: CheckResult; final: boolean };

const RETRY_AFTER_MS = 30_000;

const scope = self as unknown as DedicatedWorkerGlobalScope;

let proofreader: Proofreader | null = null;
let loading: Promise<void> | null = null;
let failedAt = Number.NEGATIVE_INFINITY;
let lastTurn: Promise<unknown> = Promise.resolve();

function load(): Promise<void> {
	loading ??= createProofreader(
		createBinaryModuleFromUrl(String(slimBinary.url), "slim"),
	)
		.then((ready) => {
			proofreader = ready;
		})
		.catch((error: unknown) => {
			failedAt = performance.now();
			console.error("Spelling and grammar could not load", error);
		})
		.finally(() => {
			loading = null;
		});
	return loading;
}

async function proofread(
	markdown: string,
	options: CheckOptions,
): Promise<CorrectnessEngine> {
	if (!proofreader) return { state: "unavailable", issues: [] };
	try {
		return await proofreader.proofread(markdown, options);
	} catch (error) {
		console.error("Spelling and grammar stopped", error);
		proofreader = null;
		failedAt = performance.now();
		return { state: "unavailable", issues: [] };
	}
}

function proofreadInTurn(
	markdown: string,
	options: CheckOptions,
): Promise<CorrectnessEngine> {
	const turn = lastTurn.then(() => proofread(markdown, options));
	lastTurn = turn;
	return turn;
}

scope.onmessage = async (event: MessageEvent<CheckRequest>) => {
	const { id, markdown, options } = event.data;
	const send = (result: CheckResult, final: boolean) =>
		scope.postMessage({
			type: "result",
			id,
			result,
			final,
		} satisfies CheckResponse);

	const style = await runStyle(markdown, options).catch((error: unknown) => {
		console.error("Style checks failed", error);
		return { issues: [], stats: null };
	});
	if (options.isOtherLanguage) {
		send(
			toResult(markdown, options, style, { state: "not-english", issues: [] }),
			true,
		);
		return;
	}
	if (!proofreader && performance.now() - failedAt > RETRY_AFTER_MS) {
		send(
			toResult(markdown, options, style, { state: "loading", issues: [] }),
			false,
		);
		await load();
	}
	send(
		toResult(
			markdown,
			options,
			style,
			await proofreadInTurn(markdown, options),
		),
		true,
	);
};
scope.postMessage({ type: "started" } satisfies CheckResponse);
