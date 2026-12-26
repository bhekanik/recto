import { type FunctionReference, getFunctionName } from "convex/server";

type Query = FunctionReference<"query">;
type Args = Record<string, unknown>;
type Answer = unknown | ((args: Args) => unknown);
type Watched = {
	name: string;
	args: Args;
	result: unknown;
	request: number;
	listeners: Set<() => void>;
};

export const ROUND_TRIP_MS = 5;

export function asQueryResult(answer: unknown) {
	if (answer === undefined) return { status: "pending" };
	return answer instanceof Error
		? { status: "error", error: answer }
		: { status: "success", data: answer };
}

export const answeringClient = {
	watchQuery: () => ({
		onUpdate(answered: () => void) {
			const timer = setTimeout(answered, 0);
			return () => clearTimeout(timer);
		},
	}),
};

export function fakeServer(answers: Record<string, Answer>) {
	const watched = new Map<string, Watched>();
	const mutations: Record<string, (args: Args) => Promise<unknown>> = {};
	const asked: string[] = [];
	const answerTo = ({ name, args }: Watched) => {
		const answer = answers[name];
		return typeof answer === "function" ? answer(args) : answer;
	};
	const settle = (entry: Watched, result: unknown) => {
		entry.result = result;
		for (const listener of [...entry.listeners]) listener();
	};
	const afterRoundTrip = (entry: Watched, change: () => void) => {
		entry.request += 1;
		const { request } = entry;
		setTimeout(() => {
			if (entry.request === request) change();
		}, ROUND_TRIP_MS);
	};
	const client = {
		watchQuery(query: Query, args: Args = {}) {
			const name = getFunctionName(query);
			const token = `${name}:${JSON.stringify(args)}`;
			return {
				journal: () => undefined,
				localQueryResult() {
					const result = watched.get(token)?.result;
					if (result instanceof Error) throw result;
					return result;
				},
				onUpdate(listener: () => void) {
					const entry = watched.get(token) ?? {
						name,
						args,
						result: undefined,
						request: 0,
						listeners: new Set(),
					};
					watched.set(token, entry);
					entry.listeners.add(listener);
					if (entry.listeners.size === 1) {
						asked.push(name);
						afterRoundTrip(entry, () => settle(entry, answerTo(entry)));
					}
					return () => {
						entry.listeners.delete(listener);
						if (entry.listeners.size > 0) return;
						afterRoundTrip(entry, () => settle(entry, undefined));
					};
				},
			};
		},
		mutation(mutation: Query, args: Args) {
			const run = mutations[getFunctionName(mutation)];
			return run ? run(args) : new Promise(() => {});
		},
	};
	return {
		client: client as never,
		answers,
		mutations,
		asked,
		push(name: string, answer: Answer) {
			answers[name] = answer;
			for (const entry of watched.values()) {
				if (entry.name !== name || entry.listeners.size === 0) continue;
				entry.request += 1;
				settle(entry, answerTo(entry));
			}
		},
	};
}
