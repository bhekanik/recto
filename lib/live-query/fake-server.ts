import { type FunctionReference, getFunctionName } from "convex/server";

type Query = FunctionReference<"query">;
type Args = Record<string, unknown>;
type Answer = unknown | ((args: Args) => unknown);
type Watched = { name: string; args: Args; result: unknown; readers: number };

export function asQueryResult(answer: unknown) {
	if (answer === undefined) return { status: "pending" };
	return answer instanceof Error
		? { status: "error", error: answer }
		: { status: "success", data: answer };
}

export function fakeServer(answers: Record<string, Answer>) {
	const watched = new Map<string, Watched>();
	const listeners = new Set<() => void>();
	const mutations: Record<string, (args: Args) => Promise<unknown>> = {};
	const answerTo = ({ name, args }: Watched) => {
		const answer = answers[name];
		return typeof answer === "function" ? answer(args) : answer;
	};
	const notify = () => {
		for (const listener of [...listeners]) listener();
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
						readers: 0,
					};
					watched.set(token, entry);
					listeners.add(listener);
					entry.readers += 1;
					if (entry.readers === 1) entry.result = answerTo(entry);
					return () => {
						entry.readers -= 1;
						listeners.delete(listener);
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
		push(name: string, answer: Answer) {
			answers[name] = answer;
			for (const entry of watched.values()) {
				if (entry.name === name && entry.readers > 0) {
					entry.result = answerTo(entry);
				}
			}
			notify();
		},
	};
}
