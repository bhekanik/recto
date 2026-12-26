import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.RECTO_URL ?? "http://localhost:4500/";
const USERS = (process.env.RECTO_USERS ?? "").split(",");
const OUT = process.env.OUT ?? "test-results/quality";
const ONLY = process.env.ONLY?.split(",");
const AXE =
	process.env.AXE ??
	createRequire(import.meta.url).resolve("axe-core/axe.min.js");
mkdirSync(OUT, { recursive: true });

const [uChrome, uPalette, uWrite, uPhone, uDevice, uFresh] = USERS;
const MAIN = "The market at the end of the line";
const EDITOR = ".ProseMirror, .cm-content";
const browser = await chromium.launch();
const results = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function studio(
	user,
	{ w = 1440, h = 900, scheme = "dark", settings } = {},
) {
	const context = await browser.newContext({
		viewport: { width: w, height: h },
		colorScheme: scheme,
		hasTouch: w < 600,
		acceptDownloads: true,
	});
	await context.addInitScript(
		([who, extra]) => {
			localStorage.setItem("stub-auth", who);
			if (extra && !localStorage.getItem("recto:studio-settings"))
				localStorage.setItem("recto:studio-settings", JSON.stringify(extra));
		},
		[user, settings ?? null],
	);
	const page = await context.newPage();
	page.setDefaultTimeout(6000);
	page.natives = [];
	page.errors = [];
	page.on("dialog", (d) => {
		page.natives.push(`${d.type()}: ${d.message()}`);
		void d.accept(d.type() === "prompt" ? "https://example.com" : undefined);
	});
	page.on("pageerror", (e) => page.errors.push(e.message));
	await page.goto(BASE, { waitUntil: "domcontentloaded" });
	await page.locator("header").first().waitFor({ timeout: 15000 });
	await wait(1200);
	return page;
}

const editor = (page) => page.locator(EDITOR).first();

async function openDoc(page, title = MAIN) {
	await page.keyboard.press("Meta+p");
	const box = page.getByRole("combobox").first();
	await box.fill(title);
	await wait(250);
	await page.keyboard.press("Enter");
	await editor(page).waitFor();
	await wait(900);
	await page.mouse.move(700, 450);
}

async function command(page, queries, name) {
	await page.keyboard.press("Meta+k");
	const box = page.getByRole("combobox").first();
	for (const query of queries) {
		await box.fill(query);
		await wait(200);
		const option = page.getByRole("option", { name }).first();
		if (await option.count()) {
			await option.click();
			await wait(450);
			return;
		}
	}
	await page.keyboard.press("Escape");
	throw new Error(`no command named ${name}`);
}

const TOOL = {
	Outline: [
		["Toggle outline panel", "Outline"],
		/outline( panel)?\b(?!.* w$)/i,
	],
	Notes: [
		["Toggle notes panel", "Notes"],
		/^(toggle |show |open |hide )?notes( panel)?\b/i,
	],
	Overflow: [
		["Toggle Overflow", "Overflow"],
		/^(toggle |show |open |hide )?overflow/i,
	],
	Comments: [
		["Toggle comments panel", "Comments"],
		/^(toggle |show |open |hide )?comments/i,
	],
	History: [["Open version history", "Version history"], /version history/i],
};
const tool = (page, name) => command(page, ...TOOL[name]);
const sideText = async (page) =>
	(await page.locator("aside").allInnerTexts()).join("\n");

const controls = (page) =>
	page.evaluate((sel) => {
		const out = [];
		for (const el of document.querySelectorAll(
			"button, a[href], [role=button], [role=option], [role=tab], [role=menuitem], [role=switch], [role=radio], select, input, textarea",
		)) {
			if (el.closest(sel) || el.closest("nextjs-portal")) continue;
			const r = el.getBoundingClientRect();
			const s = getComputedStyle(el);
			if (
				r.width < 2 ||
				r.height < 2 ||
				s.visibility === "hidden" ||
				Number(s.opacity) === 0
			)
				continue;
			if (
				r.bottom <= 0 ||
				r.top >= innerHeight ||
				r.right <= 0 ||
				r.left >= innerWidth
			)
				continue;
			const labelled = el.getAttribute("aria-labelledby");
			const name = [
				el.getAttribute("aria-label"),
				labelled ? document.getElementById(labelled)?.textContent : null,
				el.textContent,
				el.getAttribute("title"),
				el.getAttribute("placeholder"),
			]
				.filter(Boolean)
				.join(" | ")
				.slice(0, 160);
			out.push({
				name,
				x: r.x,
				y: r.y,
				w: r.width,
				h: r.height,
				field: /INPUT|TEXTAREA|SELECT/.test(el.tagName),
			});
		}
		return out;
	}, EDITOR);

async function tally(name, checks) {
	const rows = [];
	for (const [label, run] of checks) {
		let ok = false;
		let note = "";
		try {
			const value = await run();
			ok = value === true || value?.ok === true;
			note = value?.note ?? (ok ? "" : String(value?.note ?? value));
		} catch (error) {
			note = error.message.split("\n")[0].slice(0, 160);
		}
		rows.push({ label, ok, note });
	}
	const passed = rows.filter((r) => r.ok).length;
	results[name] = {
		score: (10 * passed) / rows.length,
		detail: `${passed}/${rows.length}`,
		rows,
	};
}

async function panelState(page) {
	return page.evaluate((sel) => {
		const seen = [
			...document.querySelectorAll("aside, [role=complementary]"),
		].filter((el) => {
			const r = el.getBoundingClientRect();
			return r.width > 150 && r.height > 300;
		});
		const text = document.querySelector(sel);
		const status = document.querySelector("footer")?.getBoundingClientRect();
		const p = seen[0]?.getBoundingClientRect();
		const t = text?.getBoundingClientRect();
		const mid = t
			? document.elementFromPoint(
					t.left + 30,
					Math.min(t.top + 120, innerHeight - 120),
				)
			: null;
		return {
			count: seen.length,
			width: p ? Math.round(p.width) : 0,
			editable: Boolean(mid?.closest(sel)),
			coversText: Boolean(p && t && t.right > p.left + 1 && p.bottom > t.top),
			coversStatus: Boolean(
				p && status && p.bottom > status.top + 1 && status.right > p.left + 1,
			),
		};
	}, EDITOR);
}

async function chrome() {
	const page = await studio(uChrome);
	await openDoc(page);
	const rest = (await controls(page)).filter((c) => !c.field);
	await page.screenshot({ path: `${OUT}/rest.png` });
	results["1 Calm"] = {
		score: Math.max(0, Math.min(10, 10 - 0.4 * Math.max(0, rest.length - 14))),
		detail: `${rest.length} controls`,
		rows: rest.map((c) => ({ label: c.name, ok: true, note: "" })),
	};

	const widths = [];
	const checks = [];
	for (const name of Object.keys(TOOL)) {
		await page.keyboard.press("Escape");
		await wait(150);
		await tool(page, name);
		const state = await panelState(page);
		await page.screenshot({ path: `${OUT}/side-${name.toLowerCase()}.png` });
		if (state.width) widths.push(state.width);
		const first = widths[0];
		checks.push([`${name}: opens`, () => state.count > 0]);
		checks.push([
			`${name}: shared frame`,
			() =>
				state.width > 0 &&
				state.width === first && { ok: true, note: `${state.width}px` },
		]);
		checks.push([
			`${name}: draft editable`,
			() => state.count > 0 && state.editable,
		]);
		checks.push([
			`${name}: text not covered`,
			() => state.count > 0 && !state.coversText,
		]);
		checks.push([
			`${name}: status bar not covered`,
			() => state.count > 0 && !state.coversStatus,
		]);
		checks.push([`${name}: only one open`, () => state.count === 1]);
	}
	await tally("2 One place for side tools", checks);
	await page.context().close();
}

const JOBS = [
	["Switch document", /switch document|documents|open document/i],
	["New document", /new document/i],
	["Outline", /outline/i],
	["Notes to self", /\bnotes?\b/i],
	["Comments", /comment/i],
	["Overflow", /overflow/i],
	["Version history", /history|versions/i],
	["Share", /\bshare|sharing/i],
	["Export a file", /export|\.docx|word document/i],
	["Copy the text", /\bcopy/i],
	["Light or dark", /appearance|dark/i],
	["Text size", /text size/i],
	["Typeface", /serif|typeface|body font/i],
	["Focus", /typewriter|dimming|dim /i],
	["Word goal", /goal/i],
	["Side by side", /split|side by side/i],
	["Find and replace", /find/i],
	["Keyboard shortcuts", /shortcut/i],
];

async function reach() {
	const page = await studio(uDevice);
	await openDoc(page);
	const skip =
		/command palette|sign out|delete|download|open in recto|create document|bold|italic|strike|inline code|link|heading|quote|list|code block|undo|redo|rich|raw|markdown|vim|preview|zen|restore/i;
	const first = await controls(page);
	const names = new Set(first.map((c) => c.name));
	for (const c of first) {
		if (c.field || skip.test(c.name)) continue;
		await page.mouse.click(c.x + c.w / 2, c.y + c.h / 2);
		await wait(350);
		for (const n of await controls(page)) names.add(n.name);
		await page.keyboard.press("Escape");
		await wait(150);
		const open = await page.getByRole("dialog").count();
		if (open) await page.keyboard.press("Escape");
	}
	const all = [...names];
	await tally(
		"3 Reach",
		JOBS.map(([label, re]) => [label, () => all.some((n) => re.test(n))]),
	);
	await page.context().close();
}

const SEARCHES = [
	["dark mode", /dark/i],
	["light", /light/i],
	["export word", /word|docx/i],
	["download", /export|download/i],
	["save version", /version/i],
	["history", /history/i],
	["share", /shar/i],
	["comment", /comment/i],
	["split", /split|side by side/i],
	["bigger text", /larger|bigger|increase/i],
	["font", /font|typeface/i],
	["spelling", /spell/i],
	["focus", /focus|dim|typewriter/i],
	["table of contents", /outline/i],
	["rename", /rename/i],
	["delete document", /delete/i],
	["email", /email/i],
	["find", /find/i],
	["toolbar", /toolbar/i],
	["goal", /goal/i],
	["keyboard shortcuts", /shortcut/i],
	["passive voice", /passive|prose|style check/i],
	["shorten", /trim|short/i],
	["feedback", /review|feedback|comment/i],
];

const JARGON =
	/\btoggle\b|\bmode\b|\blint\b|\blab\b|visualizer|checkpoint|re-?index|\bpane\b|preheader|\w \/ \w|\(pending|transform/i;

async function palette() {
	const page = await studio(uPalette, { settings: { aiEnabled: true } });
	await openDoc(page, "Interview");
	await wait(500);
	const options = () => page.getByRole("option").allInnerTexts();
	const checks = [];
	for (const [query, re] of SEARCHES) {
		await page.keyboard.press("Meta+k");
		await page.getByRole("combobox").first().fill(query);
		await wait(130);
		const top = (await options())
			.slice(0, 3)
			.map((t) => t.replace(/\s+/g, " "));
		checks.push([
			query,
			() =>
				top.some((t) => re.test(t))
					? true
					: { ok: false, note: top.join(" · ") },
		]);
		await page.keyboard.press("Escape");
		await wait(60);
	}
	await tally("4 Find", checks);
	const labels = new Set();
	await page.keyboard.press("Meta+k");
	for (const q of ["", ..."abcdefghijklmnopqrstuvwxyz"]) {
		await page.getByRole("combobox").first().fill(q);
		await wait(90);
		for (const t of await options()) labels.add(t.split("\n")[0]);
	}
	await page.getByRole("combobox").first().fill("");
	await wait(100);
	await page.screenshot({ path: `${OUT}/palette.png` });
	const bad = [...labels].filter((l) => JARGON.test(l));
	results["7 Plain names"] = {
		score: Math.max(0, 10 - 0.4 * bad.length),
		detail: `${bad.length} of ${labels.size} names`,
		rows: bad.map((l) => ({ label: l, ok: false, note: "" })),
	};
	await page.context().close();
}

const footer = async (page) =>
	(await page.locator("footer").first().innerText()).replace(/\s+/g, " ");

async function signals() {
	const user = uChrome;
	const page = await studio(user, { h: 880 });
	const unopened = await page.locator("header").first().innerText();
	const hasPane = (await editor(page).count()) > 0;
	const signalsPage = page;
	await openDoc(page, "Issue 40");
	await wait(1500);
	const status = await signalsPage.evaluate(
		() => document.querySelector("footer")?.innerText ?? "",
	);
	const everything = await controls(page);
	await page.keyboard.press("Meta+k");
	await page.getByRole("combobox").first().fill("spelling");
	await wait(150);
	const spell = (await page.getByRole("option").allInnerTexts())[0] ?? "";
	await page.keyboard.press("Escape");
	await command(page, ["style check"], /^turn on style check/i);
	await wait(2500);
	const style = await footer(page);
	const recorded = await dailyAfterOpen();
	await tally("5 Honest signals", [
		[
			"Opening is not writing (session)",
			() =>
				!/\+\d/.test(status) || {
					ok: false,
					note: status.replace(/\s+/g, " "),
				},
		],
		[
			"Opening is not writing (daily total)",
			() => recorded === 0 || { ok: false, note: `${recorded} words recorded` },
		],
		[
			"No document name without a document",
			() => hasPane || !/untitled/i.test(unopened),
		],
		[
			"Settings say on or off",
			() =>
				/turn (on|off)|\bon\b|\boff\b/i.test(spell) || {
					ok: false,
					note: spell,
				},
		],
		[
			"The style check marks a very wordy draft",
			() => /[1-9][\d,]* suggestion/.test(style) || { ok: false, note: style },
		],
		["Save state is in words", () => /saved|saving|synced/i.test(status)],
		[
			"Icon buttons have names",
			() => everything.every((c) => c.name.trim().length > 0),
		],
	]);
	await page.context().close();
}

async function dailyAfterOpen() {
	const page = await studio(uFresh);
	const sent = [];
	page.on("websocket", () => undefined);
	const context = page.context();
	const second = await context.newPage();
	second.on("websocket", (ws) =>
		ws.on("framesent", (f) => {
			const text = String(f.payload);
			if (text.includes("writingStats:record"))
				sent.push(Number(/"words":(\d+)/.exec(text)?.[1] ?? 0));
		}),
	);
	await page.keyboard.press("Enter").catch(() => undefined);
	await editor(page)
		.waitFor({ timeout: 2500 })
		.catch(() =>
			page
				.getByRole("button", { name: /create|start writing|new document/i })
				.first()
				.click(),
		);
	await editor(page).waitFor();
	await editor(page).click();
	await page.keyboard.type("one two three four five six seven eight nine ten", {
		delay: 10,
	});
	await wait(2500);
	await page.close();
	sent.length = 0;
	await second.goto(BASE);
	await second.locator("header").first().waitFor({ timeout: 15000 });
	await wait(1500);
	if (!(await second.locator(EDITOR).count())) await openDoc(second, "");
	await wait(1000);
	await second.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
	await wait(500);
	await context.close();
	return Math.max(
		0,
		...sent.map((n) => n - 10),
		sent.length && sent[0] === 10 ? 0 : 0,
	);
}

async function openAndWrite() {
	const checks = [];
	const page = await studio(uWrite);
	await wait(800);
	const opened = (await editor(page).count()) > 0;
	const focused = await page.evaluate(
		(s) => Boolean(document.activeElement?.closest(s)),
		EDITOR,
	);
	checks.push(["New device opens the latest document", () => opened]);
	checks.push(["Caret is ready on open", () => focused]);
	await page.context().close();

	const fresh = await studio(`${uFresh}b`);
	const already = (await editor(fresh).count()) > 0;
	if (!already)
		await fresh
			.getByRole("button", { name: /create|start writing/i })
			.first()
			.click();
	const started = Date.now();
	await editor(fresh).waitFor();
	const ready = Date.now() - started;
	await fresh.keyboard.type("First words matter. ", { delay: 15 });
	await wait(2500);
	const kept = await fresh.evaluate(
		(s) => document.querySelector(s)?.textContent ?? "",
		EDITOR,
	);
	const anywhere = await fresh.evaluate(() =>
		[...document.querySelectorAll("textarea")].map((t) => t.value).join(" "),
	);
	checks.push([
		"First run: writing after one click",
		() =>
			/First words matter/.test(kept + anywhere) || {
				ok: false,
				note: `body: ${kept}`,
			},
	]);
	checks.push([
		"First run: ready within a second",
		() => ready < 1000 || { ok: false, note: `${ready} ms` },
	]);
	await editor(fresh).click();
	await fresh.keyboard.type("Second line stays.", { delay: 15 });
	await wait(2500);
	await fresh.reload();
	await editor(fresh).waitFor({ timeout: 10000 });
	await wait(1200);
	const after = await fresh.evaluate(
		(s) => document.querySelector(s)?.textContent ?? "",
		EDITOR,
	);
	checks.push([
		"Reload returns to the same text",
		() =>
			/Second line stays/.test(after) || {
				ok: false,
				note: after.slice(0, 80),
			},
	]);
	await fresh.context().close();
	await tally("6 Open and write", checks);
}

async function axe(page) {
	await page.evaluate(readFileSync(AXE, "utf8"));
	return page.evaluate(async () => {
		const r = await window.axe.run(document, {
			runOnly: [
				"wcag2a",
				"wcag2aa",
				"wcag21a",
				"wcag21aa",
				"wcag22aa",
				"best-practice",
			],
		});
		return r.violations.map(
			(v) =>
				`${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(" ").slice(0, 90)}`,
		);
	});
}

async function accessible() {
	const rows = [];
	const users = [uPalette, uPhone, uDevice, uWrite];
	await Promise.all(
		[
			["dark desktop", { scheme: "dark" }],
			["light desktop", { scheme: "light" }],
			["dark phone", { scheme: "dark", w: 390, h: 844 }],
			["light phone", { scheme: "light", w: 390, h: 844 }],
		].map(async ([label, options], i) => {
			const page = await studio(users[i], options);
			await openDoc(page);
			const check = async (surface) => {
				for (const v of await axe(page))
					rows.push({ label: `${label} · ${surface}`, ok: false, note: v });
			};
			await check("document");
			await page.keyboard.press("Meta+k");
			await wait(300);
			await check("palette");
			await page.keyboard.press("Escape");
			await page.keyboard.press("Meta+p");
			await wait(300);
			await check("documents");
			await page.keyboard.press("Escape");
			for (const q of ["Outline", "Comments", "Overflow", "History"]) {
				await tool(page, q);
				await wait(200);
				await check(q);
				await page.keyboard.press("Escape");
			}
			await page.context().close();
		}),
	);
	const distinct = new Set(
		rows.map((r) => `${r.label.split(" · ")[1]} ${r.note.split(" ")[0]}`),
	);
	results["8 Accessible"] = {
		score: Math.max(0, 10 - 0.5 * distinct.size),
		detail: `${distinct.size} rule × surface`,
		rows,
	};
}

async function phone() {
	const page = await studio(uPhone, { w: 390, h: 844 });
	await openDoc(page);
	await page.screenshot({ path: `${OUT}/phone.png` });
	const list = (await controls(page)).filter((c) => !c.field);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth > innerWidth + 1,
	);
	const clipped = await page.evaluate(
		() =>
			[...document.querySelectorAll("header, footer")].filter(
				(e) => e.scrollWidth > e.clientWidth + 1,
			).length,
	);
	const small = list.filter((c) => c.w < 24 || c.h < 24);
	await tool(page, "Overflow");
	await wait(300);
	await page.screenshot({ path: `${OUT}/phone-side.png` });
	const side = await page.evaluate(() => {
		const a = document.querySelector("aside")?.getBoundingClientRect();
		return a ? { left: a.left, right: a.right } : null;
	});
	await tally("9 Phone", [
		["No sideways scroll", () => !overflow],
		[
			"Bars are not clipped",
			() => clipped === 0 || { ok: false, note: `${clipped} bars overflow` },
		],
		[
			"Targets are 24 px or more",
			() =>
				small.length === 0 || {
					ok: false,
					note: small
						.map((c) => `${c.name} ${Math.round(c.w)}×${Math.round(c.h)}`)
						.join("; "),
				},
		],
		[
			"12 or fewer controls",
			() => list.length <= 12 || { ok: false, note: `${list.length}` },
		],
		[
			"Side tools fit the screen",
			() => Boolean(side && side.left >= -1 && side.right <= 391),
		],
		[
			"Side tools can be closed by touch",
			async () => {
				await page
					.locator("aside")
					.getByRole("button", { name: /close/i })
					.first()
					.click();
				await wait(300);
				return (await page.locator("aside").count()) === 0;
			},
		],
	]);
	await page.context().close();
}

async function journeys() {
	const page = await studio(uWrite, { h: 890 });
	const text = () =>
		page.evaluate((s) => document.querySelector(s)?.textContent ?? "", EDITOR);
	const native = async (run) => {
		const before = page.natives.length;
		const value = await run();
		if (page.natives.length > before)
			return { ok: false, note: `native ${page.natives.at(-1)}` };
		return value;
	};
	const end = async () => {
		await editor(page).click();
		await page.keyboard.press("Meta+ArrowDown");
	};
	await tally("10 Core journeys", [
		[
			"Write and undo",
			async () => {
				await openDoc(page, "Notes on keeping");
				await end();
				await page.keyboard.type(" Zebra.", { delay: 20 });
				await wait(700);
				const typed = (await text()).includes("Zebra");
				for (let i = 0; i < 8 && (await text()).includes("Zebra"); i++) {
					await page.keyboard.press("Meta+z");
					await wait(120);
				}
				return typed && !(await text()).includes("Zebra");
			},
		],
		[
			"Switch views without loss",
			async () => {
				const before = await text();
				await page.keyboard.press("Control+Shift+M");
				await page.locator(".cm-content").first().waitFor();
				await wait(400);
				await page.keyboard.press("Control+Shift+R");
				await page.locator(".ProseMirror").first().waitFor();
				await wait(500);
				return before.length > 40 && before === (await text());
			},
		],
		[
			"Flag a spot and see it in Notes",
			() =>
				native(async () => {
					await end();
					await page.keyboard.press("Meta+Shift+X");
					await wait(300);
					await page.keyboard.type("check the date");
					await page.keyboard.press("Enter");
					await wait(500);
					if (!(await page.locator("aside").count()))
						await page.keyboard.press("Control+Shift+N");
					await wait(500);
					const ok = (await sideText(page)).includes("check the date");
					await page.keyboard.press("Escape");
					return ok;
				}),
		],
		[
			"Set a passage aside in Overflow",
			() =>
				native(async () => {
					await editor(page).locator("p").first().click({ clickCount: 3 });
					const passage = (
						await editor(page).locator("p").first().innerText()
					).slice(0, 25);
					await page.keyboard.press("Control+Shift+X");
					await wait(900);
					if (!(await page.locator("aside textarea").count()))
						await tool(page, "Overflow");
					await wait(500);
					const ok =
						(
							await page.locator("aside textarea").first().inputValue()
						).includes(passage) && !(await text()).includes(passage);
					await page.keyboard.press("Escape");
					return ok;
				}),
		],
		[
			"Save a named version",
			() =>
				native(async () => {
					await end();
					await page.keyboard.press("Meta+s");
					await wait(400);
					const box = page.getByRole("dialog").getByRole("textbox").first();
					if (await box.count()) {
						await box.fill("Draft one");
						await page.keyboard.press("Enter");
					}
					await wait(700);
					await tool(page, "History");
					await wait(700);
					const ok = /draft one|https:\/\/example/i.test(await sideText(page));
					await page.keyboard.press("Escape");
					return ok;
				}),
		],
		[
			"Add a link",
			() =>
				native(async () => {
					await openDoc(page, "Interview");
					await editor(page).locator("p").first().dblclick();
					await command(page, ["Link"], /^(add )?link/i);
					await wait(300);
					const box = page
						.getByRole("textbox", { name: /link|url|address/i })
						.first();
					if (await box.count()) {
						await box.fill("https://example.com/a");
						await page.keyboard.press("Enter");
					}
					await wait(500);
					return (await editor(page).locator("a").count()) > 0;
				}),
		],
		[
			"Export a Markdown file",
			() =>
				native(async () => {
					await openDoc(page, "Talk outline");
					const download = page.waitForEvent("download");
					await command(
						page,
						["Export as .md", "Export Markdown", "Markdown"],
						/export.*(\.md|markdown)/i,
					);
					const file = await (await download).path();
					return readFileSync(file, "utf8").length > 50;
				}),
		],
		[
			"Open side by side from the keyboard",
			async () => {
				await page.keyboard.press("Meta+p");
				await page.getByRole("combobox").first().fill("Issue 39");
				await wait(250);
				await page.keyboard.press("Shift+Enter");
				await wait(1000);
				const panes = await page.locator("[data-pane-id]").count();
				const has = (await page.locator("main").innerText()).length > 100;
				return panes === 2 && has;
			},
		],
		[
			"Close the second view",
			async () => {
				await page.keyboard.press("Control+Shift+W");
				await wait(500);
				return (await page.locator("[data-pane-id]").count()) === 1;
			},
		],
		[
			"Delete a document with an in-app check",
			() =>
				native(async () => {
					await page.keyboard.press("Meta+p");
					await page.getByRole("combobox").first().fill("About page");
					await wait(250);
					await page
						.getByRole("button", { name: /^Delete About page/i })
						.first()
						.click();
					await wait(400);
					const confirm = page
						.getByRole("alertdialog")
						.getByRole("button", { name: /delete/i })
						.first();
					if (await confirm.count()) await confirm.click();
					await wait(900);
					await page.keyboard.press("Escape");
					await page.keyboard.press("Escape");
					await page.keyboard.press("Meta+p");
					await wait(400);
					const list = await page.getByRole("dialog").first().innerText();
					await page.keyboard.press("Escape");
					return (
						!list.includes("About page rewrite") &&
						list.includes("Reading list")
					);
				}),
		],
		[
			"No page errors",
			() => page.errors.length === 0 || { ok: false, note: page.errors[0] },
		],
		[
			"Closing a window returns you to where you were",
			async () => {
				const focus = () =>
					page.evaluate((s) => {
						const at = document.activeElement;
						return at?.closest(s)
							? "text"
							: (at?.getAttribute("aria-label") ?? at?.tagName);
					}, EDITOR);
				const wrong = [];
				const expectFocus = async (label, wanted) => {
					await page.keyboard.press("Escape");
					await wait(400);
					const at = await focus();
					if (at !== wanted) wrong.push(`${label}: ${at}`);
				};
				await editor(page).first().click();
				await page.keyboard.press("Meta+k");
				await wait(300);
				await expectFocus("palette", "text");
				await editor(page).first().click();
				await page.keyboard.press("Meta+p");
				await wait(300);
				await expectFocus("documents", "text");
				await editor(page).first().click();
				await page.keyboard.press("Meta+s");
				await wait(300);
				await expectFocus("question", "text");
				await page.getByRole("button", { name: "Command palette" }).click();
				await wait(300);
				await expectFocus("palette button", "Command palette");
				return wrong.length === 0 || { ok: false, note: wrong.join(", ") };
			},
		],
		[
			"Switch views the moment you stop typing",
			async () => {
				const lost = [];
				for (const gap of [0, 300, 500]) {
					await command(page, ["new document"], /^new document/i);
					const title = page.getByLabel("Document title");
					await title.waitFor();
					await wait(1200);
					await title.fill(`Gap ${gap}`);
					await wait(gap);
					await title.press("Enter");
					await page.keyboard.type("Last words.");
					await page.keyboard.press("Control+Shift+P");
					await wait(2000);
					const preview = await page.locator(".recto-preview").innerText();
					await page.keyboard.press("Control+Shift+R");
					await wait(800);
					if (![preview, await text()].every((t) => t.includes("Last words.")))
						lost.push(gap);
				}
				return (
					lost.length === 0 || {
						ok: false,
						note: `text lost after ${lost.join(", ")} ms`,
					}
				);
			},
		],
	]);
	await page.context().close();
}

const jobs = {
	chrome,
	reach,
	palette,
	signals,
	openAndWrite,
	accessible,
	phone,
	journeys,
};
const early = ["openAndWrite"].filter((n) => !ONLY || ONLY.includes(n));
const guard = async (name) => {
	const started = Date.now();
	try {
		await jobs[name]();
	} catch (error) {
		results[`!! ${name}`] = {
			score: 0,
			detail: error.message.split("\n")[0],
			rows: [],
		};
	}
	console.error(`${name} ${((Date.now() - started) / 1000).toFixed(0)}s`);
};
for (const name of early) await guard(name);
const lane = async (names) => {
	for (const n of names.filter(
		(n) => !early.includes(n) && (!ONLY || ONLY.includes(n)),
	))
		await guard(n);
};
await Promise.all([
	lane(["chrome", "signals"]),
	lane(["reach"]),
	lane(["palette"]),
	lane(["phone"]),
	lane(["journeys"]),
]);
await lane(["accessible"]);
await browser.close();

const order = Object.keys(results).sort(
	(a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
);
for (const k of order) {
	const r = results[k];
	console.log(`${r.score.toFixed(1).padStart(5)}  ${k}  (${r.detail})`);
	if (process.env.VERBOSE)
		for (const row of r.rows.filter((x) => !x.ok))
			console.log(`         ✗ ${row.label}${row.note ? ` — ${row.note}` : ""}`);
}
const scores = order.map((k) => results[k].score);
let overall = scores.reduce((a, b) => a + b, 0) / scores.length;
if (scores.some((s) => s < 8)) overall = Math.min(overall, 9);
console.log(`\n${overall.toFixed(1).padStart(5)}  Overall`);
writeFileSync(
	path.join(OUT, "scores.json"),
	JSON.stringify({ overall, results }, null, "\t"),
);
