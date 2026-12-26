import { readdirSync } from "node:fs";
import path from "node:path";
import { register } from "@convex-dev/rate-limiter/test";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const FOLDERS = [
	"",
	...readdirSync(import.meta.dirname, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map(
			({ parentPath, name }) =>
				`${path.relative(import.meta.dirname, path.join(parentPath, name))}/`,
		),
];

export const convexModules = Object.fromEntries(
	FOLDERS.flatMap((folder) =>
		readdirSync(path.join(import.meta.dirname, folder))
			.filter((file) => /^[^.]+\.[jt]s$/.test(file))
			.map((file): [string, () => Promise<Record<string, unknown>>] => [
				`./${folder}${file}`,
				() => import(/* @vite-ignore */ `./${folder}${file}`),
			]),
	),
);

export type Backend = TestConvex<typeof schema>;

export function limitedBackend(
	transactionLimits: { bytesRead?: number; bytesWritten?: number } = {},
): Backend {
	const t = convexTest({ schema, modules: convexModules, transactionLimits });
	register(t);
	return t;
}

export const OWNER = { subject: "owner-user", email: "owner@example.com" };
export const SUGGESTER = {
	subject: "suggester-user",
	email: "suggester@example.com",
};
export const COMMENTER = {
	subject: "commenter-user",
	email: "commenter@example.com",
};
export const STRANGER = {
	subject: "stranger-user",
	email: "stranger@example.com",
};

export function insertion(text: string): string {
	return JSON.stringify({ from: 0, to: 0, insert: text });
}

export async function createDraft(
	t: Backend,
	text: string,
	who = OWNER,
): Promise<{ documentId: Id<"documents">; nodeId: string }> {
	const owner = t.withIdentity(who);
	const { documentId, rootNodeId } = await owner.mutation(
		api.documents.create,
		{ title: "Draft" },
	);
	const nodeId = crypto.randomUUID();
	await owner.mutation(api.documents.commitEdit, {
		documentId,
		node: {
			nodeId,
			parentNodeId: rootNodeId,
			patch: insertion(text),
			snapshot: text,
			selection: null,
			origin: "device",
			createdAt: Date.now(),
		},
		markdown: text,
		wordCount: 1,
		expectedHeadNodeId: rootNodeId,
		clientMutationId: crypto.randomUUID(),
	});
	return { documentId, nodeId };
}

export function comment(quote = "Draft") {
	return { quote, prefix: "", suffix: "", offsetHint: 0 };
}
