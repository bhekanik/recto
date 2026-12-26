import type { FoundIssue } from "./types";

const SIMPLER: Record<string, readonly string[]> = {
	"a large number of": ["many"],
	"a majority of": ["most"],
	"a number of": ["some", "several"],
	"absolutely essential": ["essential"],
	"as a consequence of": ["because of"],
	"as a result of": ["because of"],
	"at a later date": ["later"],
	"at all times": ["always"],
	"at the present time": ["now"],
	"at this point in time": ["now"],
	"by means of": ["by", "with"],
	commence: ["start", "begin"],
	commenced: ["started", "began"],
	commences: ["starts", "begins"],
	"despite the fact that": ["although"],
	"due to the fact that": ["because"],
	"during the course of": ["during"],
	"each and every": ["each", "every"],
	endeavour: ["try"],
	endeavor: ["try"],
	"end result": ["result"],
	facilitate: ["help", "ease"],
	facilitates: ["helps", "eases"],
	facilitated: ["helped", "eased"],
	"first and foremost": ["first"],
	"for the purpose of": ["for", "to"],
	"for the reason that": ["because"],
	"free gift": ["gift"],
	"future plans": ["plans"],
	"give consideration to": ["consider"],
	"has the ability to": ["can"],
	"has the capacity to": ["can"],
	"have the ability to": ["can"],
	"have the capacity to": ["can"],
	"in a timely manner": ["promptly", "on time"],
	"in all likelihood": ["probably"],
	"in close proximity to": ["near"],
	"in excess of": ["more than"],
	"in light of the fact that": ["because"],
	"in order to": ["to"],
	"in regard to": ["about"],
	"in regards to": ["about"],
	"in spite of the fact that": ["although"],
	"in the absence of": ["without"],
	"in the event that": ["if"],
	"in the near future": ["soon"],
	"in the vicinity of": ["near"],
	"is able to": ["can"],
	"are able to": ["can"],
	"it is important to note that": [],
	"it should be noted that": [],
	leverage: ["use"],
	leverages: ["uses"],
	leveraging: ["using"],
	"make a decision": ["decide"],
	"make an attempt to": ["try to"],
	methodology: ["method"],
	"on a daily basis": ["daily", "every day"],
	"on a regular basis": ["regularly", "often"],
	"on the grounds that": ["because"],
	"past history": ["history"],
	"prior to": ["before"],
	"reach a conclusion": ["conclude"],
	"subsequent to": ["after"],
	"take into consideration": ["consider"],
	"the fact that": ["that"],
	"the majority of": ["most"],
	"the reason why is that": ["because"],
	"unexpected surprise": ["surprise"],
	"until such time as": ["until"],
	utilisation: ["use"],
	utilization: ["use"],
	utilise: ["use"],
	utilised: ["used"],
	utilises: ["uses"],
	utilising: ["using"],
	utilize: ["use"],
	utilized: ["used"],
	utilizes: ["uses"],
	utilizing: ["using"],
	"whether or not": ["whether"],
	"with reference to": ["about"],
	"with regard to": ["about"],
	"with regards to": ["about"],
	"with respect to": ["about"],
	"with the exception of": ["except"],
};

const PATTERN = new RegExp(
	`(?<![\\p{L}\\p{N}'’-])(?:${Object.keys(SIMPLER)
		.sort((a, b) => b.length - a.length)
		.map((phrase) => phrase.replaceAll(" ", "[ \\n]"))
		.join("|")})(?![\\p{L}\\p{N}'’-])`,
	"giu",
);

function matchCase(source: string, replacement: string): string {
	const first = source[0] ?? "";
	return first !== first.toLowerCase()
		? replacement.charAt(0).toUpperCase() + replacement.slice(1)
		: replacement;
}

export function simplerWording(prose: string): FoundIssue[] {
	const issues: FoundIssue[] = [];
	for (const match of prose.matchAll(PATTERN)) {
		const text = match[0];
		const phrase = text.toLowerCase().replaceAll("\n", " ");
		const replacements = SIMPLER[phrase];
		if (!replacements) continue;
		const from = match.index;
		const to = from + text.length;
		issues.push({
			from,
			to,
			rule: "simpler-wording",
			category: "weasel",
			message: replacements.length
				? `“${phrase}” has a simpler alternative.`
				: `“${phrase}” adds nothing. Start with the point.`,
			fixes: replacements.map((replacement) => ({
				from,
				to,
				text: matchCase(text, replacement),
			})),
		});
	}
	return issues;
}
