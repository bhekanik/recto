import { expect, it } from "vitest";

import { openSuggestions } from "./suggestion-drafts";

const SERVER = {
	markdown: "The harbour was still.\n\nThe boats stayed in.\n",
	baseNodeId: "server",
	baseMarkdown: "The harbour was still.\n\nThe boats stayed in.\n",
};
const OLDER = "The harbour was quiet.\n\nThe boats stayed in.\n";

function draft(
	projectionId: string,
	markdown: string,
	base = OLDER,
	sentMarkdown?: string,
) {
	return {
		projectionId,
		markdown,
		updatedAt: 1,
		suggestedOn: { nodeId: "older", markdown: base, sentMarkdown },
	};
}

it("adds unsent words to newer text from the server", () => {
	const unsent = draft("mine", OLDER.replace("boats", "ships"));
	expect(openSuggestions(SERVER, [unsent])).toEqual({
		...SERVER,
		unsentMarkdown: SERVER.markdown.replace("boats", "ships"),
		coversSavedText: false,
		takenIds: ["mine"],
	});
});

it("keeps unsent words that conflict on their own base, so the owner sees the conflict", () => {
	const unsent = draft("mine", OLDER.replace("quiet", "silent"));
	expect(openSuggestions(SERVER, [unsent])).toMatchObject({
		markdown: SERVER.markdown,
		baseNodeId: "older",
		baseMarkdown: OLDER,
		unsentMarkdown: OLDER.replace("quiet", "silent"),
		coversSavedText: true,
	});
});

it("leaves an older draft on the device when newer unsent words replaced the same passage", () => {
	const newest = draft(
		"newest",
		SERVER.markdown.replace("in.", "home."),
		SERVER.markdown,
	);
	const older = draft("older", OLDER.replace("in.", "out."));
	expect(openSuggestions(SERVER, [newest, older])).toMatchObject({
		unsentMarkdown: SERVER.markdown.replace("in.", "home."),
		takenIds: ["newest"],
	});
});

it("keeps an undo of words whose save was not answered before the page closed", () => {
	const undone = draft("undo", OLDER, OLDER, SERVER.markdown);
	expect(openSuggestions(SERVER, [undone])).toMatchObject({
		baseNodeId: "server",
		unsentMarkdown: OLDER,
	});
});
