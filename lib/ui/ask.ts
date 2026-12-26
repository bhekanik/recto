export type TextQuestion = {
	kind: "text";
	title: string;
	label: string;
	initial: string;
	confirm: string;
	hint?: string;
};

export type ConfirmQuestion = {
	kind: "confirm";
	title: string;
	description: string;
	confirm: string;
};

export type Question = TextQuestion | ConfirmQuestion;
type Answer = string | boolean | null;
export type PendingQuestion = {
	question: Question;
	answer: (value: Answer) => void;
};

type Host = (pending: PendingQuestion | null) => void;

let host: Host | null = null;
let current: PendingQuestion | null = null;

export function connectAskHost(next: Host): () => void {
	host = next;
	return () => {
		if (host !== next) return;
		current?.answer(null);
		host = null;
	};
}

function ask(question: Question): Promise<Answer> {
	current?.answer(null);
	return new Promise((resolve) => {
		if (!host) {
			resolve(null);
			return;
		}
		const pending: PendingQuestion = {
			question,
			answer: (value) => {
				if (current !== pending) return;
				current = null;
				host?.(null);
				resolve(value);
			},
		};
		current = pending;
		host(pending);
	});
}

export async function askText(
	question: Omit<TextQuestion, "kind">,
): Promise<string | null> {
	const answer = await ask({ kind: "text", ...question });
	return typeof answer === "string" ? answer : null;
}

export async function askConfirm(
	question: Omit<ConfirmQuestion, "kind">,
): Promise<boolean> {
	return (await ask({ kind: "confirm", ...question })) === true;
}

export function askLink(): Promise<string | null> {
	return askText({
		title: "Add a link",
		label: "Link address",
		initial: "https://",
		confirm: "Add link",
	}).then((href) => {
		const trimmed = href?.trim() ?? "";
		return trimmed === "" || trimmed === "https://" ? null : trimmed;
	});
}
