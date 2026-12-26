import { characterEntities } from "character-entities";

/**
 * Finding the stored files a piece of Markdown points at.
 *
 * A served Convex file URL looks like `.../api/storage/<token>`, and the token
 * is NOT the `_storage` document id (verified live 2026-07-05; see the comment
 * on `files.orphanSweep`). The client inserts the served URL, so that segment is
 * what actually appears in a document; the raw id is matched too, belt and
 * braces, for any text that ever embedded one.
 *
 * Shared by the account purge's foreign-reference survey and by the blob-owner
 * backfill, which ask the same question from opposite directions.
 */

/**
 * `/api/storage/<token>` as it appears inside a Markdown link or image.
 *
 * The token is matched as "everything up to a Markdown or URL delimiter"
 * rather than a fixed alphabet. Production tokens are UUIDs, but Convex does
 * not promise that — convex-test issues base64, which `[A-Za-z0-9_-]+` silently
 * truncated at the first `+`, producing a token that matched nothing. Over-
 * capturing is harmless here: a token is only ever compared for equality
 * against a real file's segment.
 */
const SERVED_URL = /\/api\/storage\/([^\s)"'<>\]]+)/g;

/** The part of a capture before trailing punctuation or an escape. */
const TOKEN_HEAD = /^[A-Za-z0-9+/=_%-]+/;

/**
 * A bare Convex document id: 32 characters of the id alphabet, not touching a
 * word character on either side. Deliberately narrow — a looser pattern would
 * pull in ordinary words and inflate the token set until it hit its cap.
 */
const BARE_ID = /(?<![A-Za-z0-9_-])([a-z][a-z0-9]{31})(?![A-Za-z0-9_-])/g;

const ESCAPE =
	/\\(?:u([0-9a-fA-F]{4})|([\s\S]))|&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));|%([0-7][0-9a-fA-F])/g;
const MAX_ESCAPE_DEPTH = 4;
const MAX_CODE_POINT = 0x10ffff;
const LONE_SURROGATE = /\p{Surrogate}/gu;

function unescapeOnce(text: string): string {
	return text.replace(
		ESCAPE,
		(
			written: string,
			unit?: string,
			char?: string,
			decimal?: string,
			hex?: string,
			name?: string,
			percent?: string,
		) => {
			const code = unit ?? percent;
			if (code) return String.fromCharCode(Number.parseInt(code, 16));
			if (char) return "bfnrt".includes(char) ? " " : char;
			if (name) {
				return Object.hasOwn(characterEntities, name)
					? (characterEntities[name] ?? written)
					: written;
			}
			const point = decimal
				? Number.parseInt(decimal, 10)
				: Number.parseInt(hex ?? "", 16);
			return point > MAX_CODE_POINT ? "\ufffd" : String.fromCodePoint(point);
		},
	);
}

/** Every storage token this text could be referring to. */
export function extractStorageTokens(text: string): string[] {
	const tokens = new Set<string>();
	let form = text.replace(LONE_SURROGATE, "\ufffd");
	for (let depth = 0; depth <= MAX_ESCAPE_DEPTH; depth += 1) {
		for (const match of form.matchAll(SERVED_URL)) {
			if (!match[1]) continue;
			tokens.add(match[1]);
			const head = match[1].match(TOKEN_HEAD)?.[0];
			if (!head) continue;
			tokens.add(head);
			tokens.add(head.replace(/(?<=.)_+$/, ""));
		}
		for (const match of form.matchAll(BARE_ID)) {
			if (match[1]) tokens.add(match[1]);
		}
		const next = unescapeOnce(form).replace(LONE_SURROGATE, "\ufffd");
		if (next === form) break;
		form = next;
	}
	return [...tokens];
}

/**
 * The tokens a stored file could be referred to by: whatever its served URL
 * carries, plus its raw `_storage` id.
 *
 * Deliberately the SAME extraction the document side uses. Deriving one side
 * with `new URL(url).pathname.split("/").pop()` and the other with this regex
 * looks equivalent and is not: a token containing `/` is truncated by the split
 * and kept whole by the regex, so the two never match.
 */
export function storageFileTokens(
	storageId: string,
	url: string | null,
): string[] {
	const tokens = [storageId];
	if (url !== null) tokens.push(...extractStorageTokens(url));
	return tokens;
}
