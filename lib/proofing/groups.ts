import { type Issue, type IssueFix, isCorrectness } from "./types";

export type IssueGroup = {
	key: string;
	first: Issue;
	issues: Issue[];
	sharedFix: IssueFix | null;
};

function fixInCommon(issues: readonly Issue[], first: Issue): IssueFix | null {
	const fix = first.fixes[0];
	if (!fix || !isCorrectness(first.category)) return null;
	const wanted = fix.text.toLowerCase();
	return issues.every((issue) => issue.fixes[0]?.text.toLowerCase() === wanted)
		? fix
		: null;
}

export function groupIssues(issues: readonly Issue[]): IssueGroup[] {
	const groups = Map.groupBy(
		issues,
		(issue) => `${issue.rule}\n${issue.text.toLowerCase()}`,
	);
	return [...groups].flatMap(([key, members]) => {
		const [first] = members;
		return first
			? [
					{
						key,
						first,
						issues: members,
						sharedFix: fixInCommon(members, first),
					},
				]
			: [];
	});
}
