import type { ConvexReactClient } from "convex/react";
import type { FunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { useCallback, useSyncExternalStore } from "react";

import { classifyRefusal } from "@/lib/sync/refusal";

type Request = {
	query: FunctionReference<"query">;
	args: Record<string, Value>;
};
type Failure = {
	client: ConvexReactClient;
	requests: Record<string, Request>;
	error: Error;
};
type Asking = Failure & {
	status: "waiting" | "asking" | "answered";
	tries: number;
	failedAt: number;
	isStuck: boolean;
	stop: () => void;
};

const DELAYS_MS = [1_000, 2_000, 4_000, 4_000, 8_000, 15_000, 30_000, 60_000];
const SHORT_OUTAGE_MS = 10_000;

const askings = new Map<string, Asking>();
const listeners = new Map<string, Set<() => void>>();

export const isRefusal = (error: unknown) =>
	classifyRefusal(error).code !== undefined;

function set(key: string, asking: Asking | null): void {
	if (asking) askings.set(key, asking);
	else askings.delete(key);
	for (const listener of listeners.get(key) ?? []) listener();
}

function subscribe(key: string, listener: () => void): () => void {
	const readers = listeners.get(key) ?? new Set();
	listeners.set(key, readers.add(listener));
	return () => {
		readers.delete(listener);
		if (readers.size > 0) return;
		listeners.delete(key);
		stopAsking(key);
	};
}

export function stopAsking(key: string): void {
	const asking = askings.get(key);
	if (!asking) return;
	asking.stop();
	set(key, null);
}

export function askAgain(key: string): void {
	const asking = askings.get(key);
	if (!asking || asking.status === "asking") return;
	asking.stop();
	const unanswered = new Set(Object.keys(asking.requests));
	const stops: (() => void)[] = [];
	const timer = setTimeout(() => {
		for (const [id, { query, args }] of Object.entries(asking.requests)) {
			const watch = asking.client.watchQuery(query, args);
			const stop = watch.onUpdate(() => {
				if (!unanswered.delete(id) || unanswered.size > 0) return;
				set(key, { ...next, status: "answered" });
			});
			stops.push(stop);
		}
	}, 0);
	const next: Asking = {
		...asking,
		status: "asking",
		stop: () => {
			clearTimeout(timer);
			for (const stop of stops) stop();
		},
	};
	set(key, next);
}

export function reportFailure(key: string, failure: Failure): void {
	const last = askings.get(key);
	const isRefused = isRefusal(failure.error);
	if (last?.status === "asking") return;
	if (last?.status === "waiting" && isRefusal(last.error) === isRefused) return;
	last?.stop();
	const isSame =
		last && Object.keys(failure.requests).some((id) => id in last.requests);
	const { tries, failedAt } = isSame
		? last
		: { tries: 0, failedAt: Date.now() };
	const delay = DELAYS_MS[Math.min(tries, DELAYS_MS.length - 1)];
	const timer = isRefused ? undefined : setTimeout(() => askAgain(key), delay);
	set(key, {
		...failure,
		status: "waiting",
		tries: tries + 1,
		failedAt,
		isStuck: isRefused || Date.now() - failedAt >= SHORT_OUTAGE_MS,
		stop: () => clearTimeout(timer),
	});
}

export function reportAnswer(key: string): void {
	if (askings.get(key)?.status !== "asking") stopAsking(key);
}

export function useAsking(key: string | null): Asking | undefined {
	const listen = useCallback(
		(listener: () => void) =>
			key === null ? () => {} : subscribe(key, listener),
		[key],
	);
	const read = () => (key === null ? undefined : askings.get(key));
	return useSyncExternalStore(listen, read, () => undefined);
}
