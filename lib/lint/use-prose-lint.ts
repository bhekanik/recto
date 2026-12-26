"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import { whenIdle } from "@/lib/loading/when-idle";
import { splitFrontmatter } from "@/lib/markdown";
import { analyzeInParts } from "./in-parts";
import { proseAnalysis } from "./load";
import type {
	LintIssue,
	LintOptions,
	LintWorkerMessage,
	LintWorkerRequest,
} from "./types";

type LintResult = {
	/** Issues with offsets into the body — for Milkdown (rich) via text re-search. */
	bodyIssues: LintIssue[];
	/** Same issues shifted into the full canonical string — for CodeMirror (raw/vim). */
	docIssues: LintIssue[];
	/** Number of issues (the status-bar count), or null when the check failed. */
	count: number | null;
};

const EMPTY: LintResult = { bodyIssues: [], docIssues: [], count: 0 };
const FAILED: LintResult = { ...EMPTY, count: null };
const DEBOUNCE_MS = 400;
const WORKER_START_MS = 10_000;

/**
 * Shift body-relative issues into full-canonical-doc coordinates for CodeMirror,
 * whose document string is the whole canonical Markdown (frontmatter included).
 */
function shiftToDoc(shift: number, bodyIssues: LintIssue[]): LintIssue[] {
	if (shift === 0) return bodyIssues;
	return bodyIssues.map((i) => ({
		...i,
		from: i.from + shift,
		to: i.to + shift,
	}));
}

/**
 * Run the prose linter off the typing hot path. Debounced 400ms after each
 * `changeSignal` change; reads the live editor text via `getMarkdown` (never a
 * reactive query — the editor owns live state), strips frontmatter, and analyzes
 * the body in a Web Worker. If the worker can't be constructed, fails, or never
 * says it has started, the main thread analyzes the text instead, a short part at
 * a time and only when idle.
 *
 * Returns `bodyIssues` (for Milkdown), `docIssues` (for CodeMirror), and `count`.
 * When `enabled` is false it does no work and returns empties.
 */
export function useProseLint(
	getMarkdown: () => string,
	options: LintOptions,
	enabled: boolean,
	changeSignal: unknown,
): LintResult {
	const [result, setResult] = useState<LintResult>(EMPTY);

	const getMarkdownRef = useRef(getMarkdown);
	getMarkdownRef.current = getMarkdown;
	const optionsRef = useRef(options);
	optionsRef.current = options;

	const workerRef = useRef<Worker | null>(null);
	const workerBrokenRef = useRef(false);
	const startTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	);
	const cancelIdleRef = useRef<(() => void) | null>(null);
	// Monotonic request id so a slow worker reply for stale text is ignored.
	const reqIdRef = useRef(0);

	const stopWorker = useCallback(() => {
		clearTimeout(startTimerRef.current);
		workerRef.current?.terminate();
		workerRef.current = null;
	}, []);

	useEffect(
		() => () => {
			stopWorker();
			reqIdRef.current += 1;
			cancelIdleRef.current?.();
		},
		[stopWorker],
	);

	const apply = useCallback((canonical: string, bodyIssues: LintIssue[]) => {
		const { frontmatter } = splitFrontmatter(canonical);
		setResult({
			bodyIssues,
			docIssues: shiftToDoc(frontmatter.length, bodyIssues),
			count: bodyIssues.length,
		});
	}, []);

	const analyzeWhenIdle = useCallback(async () => {
		const id = ++reqIdRef.current;
		const canonical = getMarkdownRef.current();
		const isWanted = () =>
			new Promise<boolean>((resolve) => {
				cancelIdleRef.current = whenIdle(() =>
					resolve(id === reqIdRef.current),
				);
			});
		try {
			const { analyze } = await proseAnalysis.load();
			const issues = await analyzeInParts(
				splitFrontmatter(canonical).body,
				(part) => analyze(part, optionsRef.current),
				isWanted,
			);
			if (issues && id === reqIdRef.current) apply(canonical, issues);
		} catch (error) {
			console.error("Style check failed", error);
			if (id === reqIdRef.current) setResult(FAILED);
		}
	}, [apply]);

	const getWorker = useCallback((): Worker | null => {
		if (workerRef.current || workerBrokenRef.current) return workerRef.current;
		const giveUp = () => {
			stopWorker();
			workerBrokenRef.current = true;
			void analyzeWhenIdle();
		};
		try {
			const worker = new Worker(new URL("./worker.ts", import.meta.url));
			worker.addEventListener(
				"message",
				({ data }: MessageEvent<LintWorkerMessage>) => {
					clearTimeout(startTimerRef.current);
					if (data.type === "started" || data.id !== reqIdRef.current) return;
					if (data.type === "failed") setResult(FAILED);
					else apply(getMarkdownRef.current(), data.issues);
				},
			);
			worker.addEventListener("error", giveUp);
			startTimerRef.current = setTimeout(giveUp, WORKER_START_MS);
			workerRef.current = worker;
		} catch {
			workerBrokenRef.current = true;
		}
		return workerRef.current;
	}, [analyzeWhenIdle, apply, stopWorker]);

	const run = useDebouncedCallback(() => {
		if (!enabled) return;
		const worker = getWorker();
		if (!worker) {
			void analyzeWhenIdle();
			return;
		}
		worker.postMessage({
			id: ++reqIdRef.current,
			text: splitFrontmatter(getMarkdownRef.current()).body,
			options: optionsRef.current,
		} satisfies LintWorkerRequest);
	}, DEBOUNCE_MS);

	// Re-analyze on edits (debounced) and whenever enable/options change. When the
	// linter is off, clear immediately so highlights vanish the moment it's toggled.
	// `options`/`changeSignal` are intentional re-analyze triggers read via refs,
	// so they aren't referenced directly in the body but must stay in the deps.
	// biome-ignore lint/correctness/useExhaustiveDependencies: options + changeSignal are deliberate re-run triggers consumed through refs
	useEffect(() => {
		if (!enabled) {
			run.cancel();
			reqIdRef.current += 1;
			setResult(EMPTY);
			return;
		}
		run();
	}, [enabled, options, changeSignal, run]);

	return useMemo(() => (enabled ? result : EMPTY), [enabled, result]);
}
