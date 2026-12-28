import { whenIdle } from "@/lib/loading/when-idle";
import { writingChecks } from "./load";
import type { CheckOptions, CheckResult } from "./types";
import type { CheckRequest, CheckResponse } from "./worker";

type Pending = {
	markdown: string;
	options: CheckOptions;
	onResult: (result: CheckResult, final: boolean) => void;
};

const WORKER_START_MS = 10_000;

const NOTHING_CHECKED: CheckResult = {
	issues: [],
	stats: null,
	engine: "unavailable",
};

let worker: Worker | null = null;
let workerFailed = false;
let startTimer: ReturnType<typeof setTimeout> | undefined;
let users = 0;
let lastId = 0;
const pending = new Map<number, Pending>();

async function checkWithoutWorker(request: Pending): Promise<void> {
	try {
		const { runStyle, toResult } = await writingChecks.load();
		const style = await runStyle(
			request.markdown,
			request.options,
			() => new Promise((resolve) => whenIdle(() => resolve(users > 0))),
		);
		request.onResult(
			toResult(request.markdown, request.options, style, {
				state: "unavailable",
				issues: [],
			}),
			true,
		);
	} catch (error) {
		console.error("Writing check failed", error);
		request.onResult(NOTHING_CHECKED, true);
	}
}

function abandonWorker(): void {
	clearTimeout(startTimer);
	workerFailed = true;
	worker?.terminate();
	worker = null;
	const waiting = [...pending.values()];
	pending.clear();
	for (const request of waiting) void checkWithoutWorker(request);
}

function startWorker(): Worker | null {
	if (worker || workerFailed) return worker;
	try {
		worker = new Worker(new URL("./worker.ts", import.meta.url));
	} catch {
		workerFailed = true;
		return null;
	}
	worker.addEventListener("message", (event: MessageEvent<CheckResponse>) => {
		clearTimeout(startTimer);
		if (event.data.type === "started") return;
		const { id, result, final } = event.data;
		const request = pending.get(id);
		if (final) pending.delete(id);
		request?.onResult(result, final);
	});
	worker.addEventListener("error", abandonWorker);
	startTimer = setTimeout(abandonWorker, WORKER_START_MS);
	return worker;
}

export function holdChecker(): () => void {
	users += 1;
	return () => {
		users -= 1;
		if (users > 0) return;
		clearTimeout(startTimer);
		worker?.terminate();
		worker = null;
		workerFailed = false;
		pending.clear();
	};
}

export function resetFailedChecker(): void {
	if (!worker) workerFailed = false;
}

export function requestCheck(
	markdown: string,
	options: CheckOptions,
	onResult: Pending["onResult"],
): void {
	const request: Pending = { markdown, options, onResult };
	const target = startWorker();
	if (!target) {
		void checkWithoutWorker(request);
		return;
	}
	lastId += 1;
	pending.set(lastId, request);
	target.postMessage({ id: lastId, markdown, options } satisfies CheckRequest);
}
