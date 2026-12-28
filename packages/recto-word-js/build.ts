import { createHash } from "node:crypto";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import JSZip from "jszip";

const result = await Bun.build({
	entrypoints: [join(import.meta.dir, "entry.ts")],
	target: "browser",
	format: "iife",
	minify: true,
	conditions: ["worker"],
	banner: `globalThis.self = globalThis.global = globalThis;
globalThis.console ||= { log(){}, info(){}, warn(){}, error(){}, debug(){} };
globalThis.setTimeout = (fn, delay, ...args) => {
  const timer = { active: true };
  Promise.resolve().then(() => { if (timer.active) fn(...args); });
  return timer;
};
globalThis.clearTimeout = timer => { if (timer) timer.active = false; };
globalThis.setImmediate = (fn, ...args) => Promise.resolve().then(() => fn(...args));`,
	throw: true,
});
const artifact = result.outputs[0];
if (!artifact) throw new Error("Missing Word bundle");
const code = await artifact.text();
const realm: {
	exportWord?: (
		markdown: string,
		title: string,
	) => { data?: string; error?: string; done: Promise<void> };
} = {};
runInNewContext(code, realm);
if (!realm.exportWord) throw new Error("Missing Word renderer");
const output = realm.exportWord(
	`# Café

[link](/here) [bad](javascript:alert) ![picture](/picture.png)

| Value |
| :---: |
| Body  |

- [x] Done[^1]

[^1]: Note`,
	"Draft",
);
await output.done;
if (!output.data) throw new Error(output.error ?? "Word export did not finish");
const zip = await JSZip.loadAsync(output.data, { base64: true });
const body = await zip.file("word/document.xml")?.async("string");
const links = await zip.file("word/_rels/document.xml.rels")?.async("string");
const notes = await zip.file("word/footnotes.xml")?.async("string");
if (
	!body?.includes("Café") ||
	!body.includes('<w:jc w:val="center"/>') ||
	!body.includes("Done") ||
	!body.includes("bad") ||
	!links?.includes("https://recto.app/here") ||
	!links.includes("https://recto.app/picture.png") ||
	links.includes("javascript:") ||
	!notes?.includes("Note")
)
	throw new Error("Word export failed the content check");
await Bun.write(join(import.meta.dir, "dist/recto-word.js"), code);
const sha256 = createHash("sha256").update(code).digest("hex");
await Bun.write(
	join(import.meta.dir, "manifest.json"),
	JSON.stringify({ sha256 }),
);
