import {
	ENGLISH_VARIETIES,
	type EnglishVariety,
	type EnglishVarietySetting,
} from "./types";

const BY_REGION: Record<string, EnglishVariety> = {
	US: "american",
	PH: "american",
	LR: "american",
	AU: "australian",
	CA: "canadian",
	IN: "indian",
};

export const VARIETY_TAGS: Record<EnglishVariety, string> = {
	american: "en-US",
	british: "en-GB",
	australian: "en-AU",
	canadian: "en-CA",
	indian: "en-IN",
};

const SAFE_LANG_TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

export function varietyFor(locale: string): EnglishVariety {
	const [language, ...parts] = locale.replaceAll("_", "-").split("-");
	const region = parts.findLast((part) => /^[a-z]{2}$/i.test(part));
	if (language?.toLowerCase() !== "en" || !region) return "american";
	return BY_REGION[region.toUpperCase()] ?? "british";
}

export function resolveVariety(setting: EnglishVarietySetting): EnglishVariety {
	if (setting !== "auto") return setting;
	return varietyFor(typeof navigator === "undefined" ? "" : navigator.language);
}

export function tagForVariety(variety: EnglishVariety): string {
	return VARIETY_TAGS[variety];
}

export function parseDocumentLanguage(
	raw: string | null | undefined,
): EnglishVariety | "other" | null {
	const trimmed = raw?.trim() ?? "";
	if (!trimmed) return null;
	const lower = trimmed.toLowerCase();
	if ((ENGLISH_VARIETIES as readonly string[]).includes(lower)) {
		return lower as EnglishVariety;
	}
	const normalized = trimmed.replaceAll("_", "-");
	const [language] = normalized.split("-");
	if (language?.toLowerCase() === "en") {
		return varietyFor(normalized);
	}
	return "other";
}

export function normalizeLangTag(
	raw: string | null | undefined,
	fallback = "en",
): string {
	const parsed = parseDocumentLanguage(raw);
	if (parsed && parsed !== "other") return VARIETY_TAGS[parsed];
	const trimmed = (raw ?? "").trim().replaceAll("_", "-");
	return SAFE_LANG_TAG.test(trimmed) ? trimmed : fallback;
}

export type ResolvedDocumentLanguage = {
	variety: EnglishVariety;
	isOtherLanguage: boolean;
	langTag: string;
	override: EnglishVariety | "other" | null;
};

export function resolveDocumentLanguage(
	documentLang: string | null | undefined,
	defaultSetting: EnglishVarietySetting,
): ResolvedDocumentLanguage {
	const override = parseDocumentLanguage(documentLang);
	if (override === "other") {
		return {
			variety: resolveVariety(defaultSetting),
			isOtherLanguage: true,
			langTag: normalizeLangTag(documentLang, "en"),
			override,
		};
	}
	const variety = override ?? resolveVariety(defaultSetting);
	return {
		variety,
		isOtherLanguage: false,
		langTag: VARIETY_TAGS[variety],
		override,
	};
}

const VARIETY_PROSE_NAMES: Record<EnglishVariety, string> = {
	american: "American English",
	british: "British English",
	australian: "Australian English",
	canadian: "Canadian English",
	indian: "Indian English",
};

export function aiLanguageInstruction(
	documentLang: string | null | undefined,
): string | null {
	const parsed = parseDocumentLanguage(documentLang);
	if (!parsed) return null;
	if (parsed === "other") {
		const tag = normalizeLangTag(documentLang, "");
		return tag
			? `This draft is written in language "${tag}". Keep its language and spelling conventions.`
			: null;
	}
	return `This draft uses ${VARIETY_PROSE_NAMES[parsed]}. Use ${VARIETY_PROSE_NAMES[parsed]} spelling and conventions, and do not flag valid ${VARIETY_PROSE_NAMES[parsed]} spellings as errors.`;
}
