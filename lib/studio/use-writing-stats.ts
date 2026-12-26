"use client";

import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
	currentStreak,
	type GoalKind,
	type GoalProgress,
	goalProgress,
	localDateKey,
} from "@/lib/stats/streak";
import { createWrittenWords } from "@/lib/stats/written";
import type { GoalScope } from "@/lib/studio/use-studio-settings";

type UseWritingStatsArgs = {
	activeDocId: Id<"documents"> | null;
	countReady: boolean;
	activeWordCount: number;
	goalScope: GoalScope;
	wordGoalTarget: number;
	dailyGoalTarget: number;
	wordGoalKind: GoalKind;
};

export type UseWritingStatsResult = {
	sessionWords: number;
	todayWords: number;
	streakDays: number;
	goalProgressValue: GoalProgress;
	goalTarget: number;
	goalLabel: string;
};

const FLUSH_DELAY_MS = 30_000;

export function useWritingStats({
	activeDocId,
	countReady,
	activeWordCount,
	goalScope,
	wordGoalTarget,
	dailyGoalTarget,
	wordGoalKind,
}: UseWritingStatsArgs): UseWritingStatsResult {
	const [written] = useState(createWrittenWords);
	const recordedBeforeRef = useRef(new Map<string, number>());
	const sentRef = useRef(new Map<string, number>());
	const [counts, setCounts] = useState({ session: 0, today: 0 });

	const dailyStats = useQuery(api.writingStats.list, {});
	const today = localDateKey();
	const recordStats = useMutation(api.writingStats.record);

	const totalFor = useCallback(
		(date: string) =>
			(recordedBeforeRef.current.get(date) ?? 0) + written.day(date),
		[written],
	);

	const flush = useCallback(() => {
		for (const date of written.days()) {
			const words = totalFor(date);
			if (written.day(date) <= 0) continue;
			if (words <= (sentRef.current.get(date) ?? 0)) continue;
			sentRef.current.set(date, words);
			void recordStats({ date, words }).catch(() => {
				sentRef.current.delete(date);
			});
		}
	}, [recordStats, totalFor, written]);
	const flushSoon = useDebouncedCallback(flush, FLUSH_DELAY_MS);

	useEffect(() => {
		for (const row of dailyStats ?? []) {
			if (sentRef.current.has(row.date)) continue;
			recordedBeforeRef.current.set(row.date, row.words);
		}
	}, [dailyStats]);

	useEffect(() => {
		if (!activeDocId || !countReady) {
			setCounts((prev) =>
				prev.session === 0 ? prev : { ...prev, session: 0 },
			);
			return;
		}
		const date = localDateKey();
		written.observe(activeDocId, activeWordCount, date);
		setCounts({
			session: written.session(activeDocId),
			today: written.day(date),
		});
		if (written.day(date) > 0) flushSoon();
	}, [activeDocId, countReady, activeWordCount, written, flushSoon]);

	useEffect(() => {
		const flushNow = () => {
			flushSoon.cancel();
			flush();
		};
		window.addEventListener("beforeunload", flushNow);
		return () => {
			window.removeEventListener("beforeunload", flushNow);
			flushNow();
		};
	}, [flush, flushSoon]);

	const recordedToday =
		dailyStats?.find((row) => row.date === today)?.words ?? 0;
	const todayWords = Math.max(recordedToday, totalFor(today), counts.today);
	const streakDays = dailyStats
		? currentStreak(
				todayWords > 0
					? [...dailyStats, { date: today, words: todayWords }]
					: dailyStats,
				today,
			)
		: 0;

	const goalWords = goalScope === "daily" ? todayWords : activeWordCount;
	const goalTarget = goalScope === "daily" ? dailyGoalTarget : wordGoalTarget;
	const goalProgressValue = useMemo(
		() => goalProgress(goalWords, goalTarget, wordGoalKind),
		[goalWords, goalTarget, wordGoalKind],
	);
	const goalLabel =
		goalTarget > 0
			? `${goalScope === "daily" ? "Daily goal" : "Goal"}: ${goalWords.toLocaleString()} of ${goalTarget.toLocaleString()} words`
			: "";

	return {
		sessionWords: counts.session,
		todayWords,
		streakDays,
		goalProgressValue,
		goalTarget,
		goalLabel,
	};
}
