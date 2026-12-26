import type { EnglishVarietySetting } from "@/lib/studio/settings-schema";
import type { EnglishVariety } from "./types";

const BY_REGION: Record<string, EnglishVariety> = {
	US: "american",
	PH: "american",
	LR: "american",
	AU: "australian",
	CA: "canadian",
	IN: "indian",
};

export function varietyFor(locale: string): EnglishVariety {
	const [language, ...parts] = locale.split("-");
	const region = parts.findLast((part) => /^[a-z]{2}$/i.test(part));
	if (language?.toLowerCase() !== "en" || !region) return "american";
	return BY_REGION[region.toUpperCase()] ?? "british";
}

export function resolveVariety(setting: EnglishVarietySetting): EnglishVariety {
	if (setting !== "auto") return setting;
	return varietyFor(typeof navigator === "undefined" ? "" : navigator.language);
}
