import type { Example } from "./types";

type Reason = { because: string; example: Example };

const EMPHASIS: Reason = {
	because:
		"is there for emphasis. Read the sentence without it. If it says the same, cut it.",
	example: { before: "It was really cold.", after: "It was freezing." },
};

const SOFTENER: Reason = {
	because: "makes you sound unsure. Cut it, unless you mean “a little”.",
	example: {
		before: "The plan is rather risky.",
		after: "The plan is risky.",
	},
};

const JUDGEMENT: Reason = {
	because:
		"tells readers what to think. Give them the fact, and they can judge it.",
	example: {
		before: "The plan clearly failed.",
		after: "The plan lost money every month.",
	},
};

const SIZE: Reason = {
	because: "leaves readers to guess. A number or a detail tells them.",
	example: {
		before: "A huge crowd came.",
		after: "Four thousand people came.",
	},
};

const NUMBER: Reason = {
	because:
		"only says that there is more than one. Name them, or leave it out. If you name them in the next sentence, it is fine.",
	example: {
		before: "We visited various cities.",
		after: "We visited Paris and Rome.",
	},
};

const UNNAMED: Reason = {
	because: "could mean anything. Name what you mean.",
	example: {
		before: "She packed her things.",
		after: "She packed her books and her coat.",
	},
};

const MANNER: Reason = {
	because:
		"props up another word. One exact word can often do the work of both.",
	example: { before: "She spoke quietly.", after: "She whispered." },
};

const WORDS: [Reason, string][] = [
	[
		EMPHASIS,
		"absolutely completely definitely especially exceedingly extremely just literally particularly perfectly really seriously simply very",
	],
	[SOFTENER, "fairly largely mildly quite rather relatively somewhat"],
	[
		JUDGEMENT,
		"clearly fortunately frankly honestly interestingly luckily obviously remarkably surprisingly unfortunately",
	],
	[SIZE, "enormously excellent huge significantly substantially tiny vast"],
	[UNNAMED, "stuff things"],
];

const REASON_FOR = new Map(
	WORDS.flatMap(([reason, words]) =>
		words.split(" ").map((word): [string, Reason] => [word, reason]),
	),
);

export function vagueWordReason(word: string): Reason {
	const lower = word.toLowerCase();
	return REASON_FOR.get(lower) ?? (lower.endsWith("ly") ? MANNER : NUMBER);
}

export const PASSIVE: Reason = {
	because:
		"is in the passive voice, so it can hide who did it. Say who, if that matters.",
	example: {
		before: "The door was opened.",
		after: "The guard opened the door.",
	},
};

export const CLICHE: Reason = {
	because:
		"is a cliché. Readers have seen it so often that they skip over it. Say what you saw or felt.",
	example: {
		before: "It was raining cats and dogs.",
		after: "The rain ran down the street like a stream.",
	},
};

export const WORDY: Reason = {
	because: "is long for what it says. Cut it, or use fewer words.",
	example: {
		before: "We left at an early point in time.",
		after: "We left early.",
	},
};

export const WEAK_OPENING: Reason = {
	because: "delays the point. Start with the subject.",
	example: { before: "So the plan failed.", after: "The plan failed." },
};
