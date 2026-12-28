"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import type { CheckSource, CheckSurface } from "@/lib/editor/checks";
import { EDITOR_CHANGE_EVENT } from "@/lib/events";
import type { StudioSettings } from "@/lib/studio/settings-schema";
import { publishCheck } from "./active-check";
import { holdChecker, requestCheck, resetFailedChecker } from "./client";
import { dismissalsKey, useDismissed } from "./dismissed";
import type { CheckOptions, CheckResult } from "./types";
import { resolveDocumentLanguage } from "./variety";

const DEBOUNCE_MS = 400;

type Args = {
	userId: string | null | undefined;
	documentId: string | null;
	documentLang?: string;
	settings: Pick<
		StudioSettings,
		| "spellcheck"
		| "lint"
		| "lintCategories"
		| "englishVariety"
		| "readingAudience"
		| "dictionary"
		| "checksOff"
	>;
	isActive: boolean;
	isEditing: boolean;
	editor: "rich" | "code";
	getSurface: () => CheckSurface | null;
	getAllSurfaces: () => (CheckSurface | null | undefined)[];
	beforeFix: () => void;
	signal: unknown;
};

type Checked = { source: CheckSource; result: CheckResult };

function withoutRefusedFixes(
	{ canApply }: CheckSource,
	result: CheckResult,
): CheckResult {
	if (!canApply) return result;
	const issues = result.issues.map((issue) => {
		const fixes = issue.fixes.filter((fix) => canApply(issue, fix));
		return fixes.length === issue.fixes.length ? issue : { ...issue, fixes };
	});
	return { ...result, issues };
}

export function useWritingCheck({
	userId,
	documentId,
	documentLang,
	settings,
	isActive,
	isEditing,
	editor,
	getSurface,
	getAllSurfaces,
	beforeFix,
	signal,
}: Args): { needsBrowserSpelling: boolean; langTag: string } {
	const {
		spellcheck,
		lint,
		lintCategories,
		englishVariety,
		readingAudience,
		dictionary,
		checksOff,
	} = settings;
	const resolvedLanguage = useMemo(
		() => resolveDocumentLanguage(documentLang, englishVariety),
		[documentLang, englishVariety],
	);
	const on = documentId !== null && (spellcheck || lint);
	const running = on && isEditing;
	const options = useMemo<CheckOptions>(
		() => ({
			correctness: spellcheck,
			style: lint ? lintCategories : null,
			variety: resolvedLanguage.variety,
			isOtherLanguage: resolvedLanguage.isOtherLanguage,
			audience: readingAudience,
			dictionary,
			checksOff,
		}),
		[
			spellcheck,
			lint,
			lintCategories,
			resolvedLanguage.variety,
			resolvedLanguage.isOtherLanguage,
			readingAudience,
			dictionary,
			checksOff,
		],
	);

	const [checked, setChecked] = useState<Checked | null>(null);
	const listKey = dismissalsKey(userId, documentId);
	const dismissed = useDismissed(listKey);

	const live = useRef({ options, getSurface, getAllSurfaces, beforeFix });
	live.current = { options, getSurface, getAllSurfaces, beforeFix };
	const generation = useRef(0);
	const inFlight = useRef(false);
	const queued = useRef(false);

	const check = useDebouncedCallback(() => {
		if (inFlight.current) {
			queued.current = true;
			return;
		}
		const source = live.current.getSurface()?.read();
		if (!source) {
			check();
			return;
		}
		const started = generation.current;
		inFlight.current = true;
		requestCheck(source.markdown, live.current.options, (result, final) => {
			if (generation.current !== started) return;
			setChecked({ source, result: withoutRefusedFixes(source, result) });
			if (!final) return;
			inFlight.current = false;
			if (!queued.current) return;
			queued.current = false;
			check();
		});
	}, DEBOUNCE_MS);

	useEffect(() => {
		if (on) return holdChecker();
	}, [on]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: another document, another editor or a stopped check makes every earlier result stale
	useEffect(() => {
		return () => {
			generation.current += 1;
			inFlight.current = false;
			queued.current = false;
			check.cancel();
			setChecked(null);
			for (const surface of live.current.getAllSurfaces()) surface?.clear();
		};
	}, [documentId, running, editor, check]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: options, signal and focus ask for a fresh check; the callback reads the live values
	useEffect(() => {
		if (running) check();
	}, [running, isActive, documentId, editor, options, signal, check]);

	useEffect(() => {
		if (!running) return;
		const onChange = (event: Event) => {
			const { detail } = event as CustomEvent<{ documentId: string }>;
			if (detail.documentId === documentId) check();
		};
		window.addEventListener(EDITOR_CHANGE_EVENT, onChange);
		return () => window.removeEventListener(EDITOR_CHANGE_EVENT, onChange);
	}, [running, documentId, check]);

	const issues = useMemo(() => {
		const hidden = new Set(dismissed);
		return (
			checked?.result.issues.filter((issue) => !hidden.has(issue.key)) ?? []
		);
	}, [checked, dismissed]);
	const hiddenCount = (checked?.result.issues.length ?? 0) - issues.length;

	useEffect(() => {
		if (!checked) return;
		if (!checked.source.show(issues)) check();
	}, [checked, issues, check]);

	const commit = useCallback(() => live.current.beforeFix(), []);
	const retryCheck = useCallback(() => {
		generation.current += 1;
		inFlight.current = false;
		queued.current = false;
		check.cancel();
		resetFailedChecker();
		setChecked(null);
		check();
		check.flush();
	}, [check]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another editor means another surface to correct
	useEffect(() => {
		if (!isActive || !running || !documentId) return;
		publishCheck({
			documentId,
			issues,
			dismissed: hiddenCount,
			dismissalsKey: listKey,
			stats: checked?.result.stats ?? null,
			engine: checked?.result.engine ?? "loading",
			surface: live.current.getSurface(),
			beforeFix: commit,
			retry: retryCheck,
		});
	}, [
		isActive,
		running,
		documentId,
		listKey,
		editor,
		issues,
		hiddenCount,
		checked,
		commit,
		retryCheck,
	]);

	useEffect(() => {
		if (!isActive || !running) return;
		return () => publishCheck(null);
	}, [isActive, running]);

	const engine = checked?.result.engine;
	return {
		needsBrowserSpelling:
			spellcheck &&
			(resolvedLanguage.isOtherLanguage ||
				engine === "unavailable" ||
				engine === "not-english"),
		langTag: resolvedLanguage.langTag,
	};
}
