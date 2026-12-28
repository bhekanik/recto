"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AskHost } from "@/components/ask-host";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadFailed } from "@/components/workspace/editor-loading";
import type { CodeMirrorEditorHandle } from "@/lib/editor/codemirror/editor";
import { FORMAT_EVENT, type FormatEventDetail } from "@/lib/editor/format";
import {
	codeEditor,
	editorForMode,
	loadEditors,
	previewPane,
	richEditor,
} from "@/lib/editor/load";
import type { MilkdownEditorHandle } from "@/lib/editor/milkdown";
import { triggerDownload } from "@/lib/export/file";
import { useLazyModule } from "@/lib/loading/lazy-module";
import {
	extensions,
	fileContents,
	type LocalFile,
	readLocalFile,
	saveLocalFile,
} from "@/lib/local/file";
import { MODE_RING, type Mode, modeToLabel } from "@/lib/modes/types";

const LOAD_ERROR =
	"Could not load the editor. Check your connection and try again.";

type Picker = (options: {
	types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle[]>;

declare global {
	interface Window {
		showOpenFilePicker?: Picker;
	}
}

export default function LocalPage() {
	const input = useRef<HTMLInputElement>(null);
	const code = useRef<CodeMirrorEditorHandle>(null);
	const rich = useRef<MilkdownEditorHandle>(null);
	const [file, setFile] = useState<LocalFile | null>(null);
	const [mode, setMode] = useState<Mode>("raw");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const [dirty, setDirty] = useState(false);
	const changed = useRef(false);
	const revision = useRef(0);
	const saved = useRef(0);
	const original = useRef("");
	const [generation, setGeneration] = useState(0);
	const [loadFailed, setLoadFailed] = useState(false);
	const [loadAttempt, setLoadAttempt] = useState(0);
	const codeModule = useLazyModule(codeEditor);
	const richModule = useLazyModule(richEditor);
	const previewModule = useLazyModule(previewPane);

	useEffect(() => {
		if (!file || loadAttempt < 0) return;
		let active = true;
		setLoadFailed(false);
		setMessage((current) => (current === LOAD_ERROR ? "" : current));
		void editorForMode(mode)
			.load()
			.then(() => {
				if (!active) return;
				setLoadFailed(false);
				setMessage((current) => (current === LOAD_ERROR ? "" : current));
				void loadEditors();
			})
			.catch(() => {
				if (!active) return;
				setLoadFailed(true);
				setMessage(LOAD_ERROR);
			});
		return () => {
			active = false;
		};
	}, [file, mode, loadAttempt]);

	useLayoutEffect(() => {
		if (mode === "rich" && file && richModule)
			rich.current?.seed(file.text, { programmatic: true });
	}, [mode, file, richModule]);

	function edit() {
		changed.current = true;
		revision.current++;
		setDirty(true);
		setMessage("");
	}

	function text() {
		rich.current?.reportLastEdit();
		if (!changed.current) return file?.text ?? "";
		return (
			code.current?.getTextSnapshot?.().typed ??
			rich.current?.getCanonicalMarkdown() ??
			file?.text ??
			""
		);
	}

	function switchMode(next: Mode) {
		if (!file || mode === next) return;
		const markdown = text();
		changed.current = false;
		setFile({ ...file, text: markdown });
		setMode(next);
	}

	async function open(selected?: File) {
		if (busy) return;
		const pick = window.showOpenFilePicker;
		if (!selected && !pick) {
			input.current?.click();
			return;
		}
		setBusy(true);
		try {
			let handle: FileSystemFileHandle | undefined;
			if (!selected && pick) {
				[handle] = await pick.call(window, {
					types: [
						{
							description: "Markdown",
							accept: { "text/markdown": extensions },
						},
					],
				});
				selected = await handle?.getFile();
			}
			if (!selected) return;
			const next = await readLocalFile(selected, handle);
			if (
				(revision.current !== saved.current ||
					rich.current?.hasUnreportedEdit?.()) &&
				!window.confirm("Discard unsaved changes and open another file?")
			)
				return;
			rich.current?.reportLastEdit();
			changed.current = false;
			setDirty(false);
			setMode("raw");
			original.current = next.original;
			saved.current = revision.current;
			setFile(next);
			setGeneration((value) => value + 1);
			setMessage("");
		} catch (error) {
			if (!(error instanceof DOMException && error.name === "AbortError"))
				setMessage(
					"Could not open the file. Choose a UTF-8 Markdown file or open a copy.",
				);
		} finally {
			setBusy(false);
		}
	}

	async function save(copy = false) {
		if (!file || busy) return;
		setBusy(true);
		try {
			const contents =
				revision.current === saved.current &&
				!rich.current?.hasUnreportedEdit?.()
					? original.current
					: fileContents(original.current, text());
			if (copy || !file.handle) {
				triggerDownload(
					new Blob([contents], { type: "text/markdown;charset=utf-8" }),
					file.name,
				);
				setMessage("Check your downloads. The original file stays unchanged.");
				return;
			}
			const saving = revision.current;
			if (!(await saveLocalFile(file.handle, original.current, contents))) {
				setMessage(
					"The file changed on disk. Download a copy to keep both versions.",
				);
				return;
			}
			original.current = contents;
			saved.current = saving;
			if (revision.current === saving) {
				setDirty(false);
				setMessage("Saved on this device.");
			}
		} catch {
			setMessage("Could not save the file. Try again or download a copy.");
		} finally {
			setBusy(false);
		}
	}

	useEffect(() => {
		function leave(event: BeforeUnloadEvent) {
			if (
				revision.current === saved.current &&
				!rich.current?.hasUnreportedEdit?.()
			)
				return;
			event.preventDefault();
			event.returnValue = true;
		}
		function shortcut(event: KeyboardEvent) {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void save();
			}
		}
		function format(event: Event) {
			const { command, href } = (event as CustomEvent<FormatEventDetail>)
				.detail;
			if (mode === "rich") {
				rich.current?.runFormat(command, { href });
				if (rich.current?.hasUnreportedEdit?.()) rich.current.reportLastEdit();
				return;
			}
			if (mode === "raw" || mode === "vim") {
				code.current?.runFormat(command, { href });
			}
		}
		window.addEventListener("beforeunload", leave);
		window.addEventListener("keydown", shortcut, true);
		window.addEventListener(FORMAT_EVENT, format);
		return () => {
			window.removeEventListener("beforeunload", leave);
			window.removeEventListener("keydown", shortcut, true);
			window.removeEventListener(FORMAT_EVENT, format);
		};
	});

	return (
		<main className="flex h-dvh flex-col bg-background text-foreground">
			<header className="flex flex-wrap items-center gap-3 border-b p-3 text-sm">
				<a href="/" className="font-semibold">
					Recto
				</a>
				<span className="min-w-0 flex-1 truncate">
					{file?.name ?? "Local Markdown"}
				</span>
				{file && (
					<Segmented
						label="Mode"
						hideLabel
						value={mode}
						options={MODE_RING.map((value) => ({
							value,
							label: modeToLabel(value),
						}))}
						onChange={switchMode}
					/>
				)}
				<Button disabled={busy} variant="outline" onClick={() => void open()}>
					Open local file
				</Button>
				<Input
					ref={input}
					type="file"
					className="hidden"
					accept={extensions.join(",")}
					aria-label="Open a Markdown copy"
					onChange={(event) => {
						const selected = event.target.files?.[0];
						event.target.value = "";
						if (selected) void open(selected);
					}}
				/>
				{file?.handle && (
					<Button disabled={busy} onClick={() => void save()}>
						Save
					</Button>
				)}
				{file && (
					<Button
						disabled={busy}
						variant="outline"
						onClick={() => void save(true)}
					>
						Download a copy
					</Button>
				)}
			</header>
			<div
				className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-muted-foreground"
				role="status"
			>
				<span>{dirty ? "Unsaved changes · " : ""}Local only</span>
				{message}
				<Button
					variant="link"
					size="sm"
					disabled={busy}
					onClick={() => input.current?.click()}
				>
					Open a copy
				</Button>
			</div>
			{!file ? (
				<section className="m-auto max-w-md space-y-4 p-6">
					<h1 className="text-2xl font-semibold">Edit a file on this device</h1>
					<p>
						Recto keeps your draft in this tab. It does not upload or sync the
						file.
					</p>
					<p>
						Open a local file to save changes directly where your browser allows
						it. Open a copy to keep the original unchanged.
					</p>
				</section>
			) : (
				<div
					key={generation}
					className="recto-editor-body min-h-0 flex-1 overflow-auto bg-[var(--color-bg-surface)]"
					spellCheck={false}
				>
					{mode === "preview" ? (
						previewModule ? (
							<previewModule.ArticlePreview
								markdown={file.text}
								className="recto-preview mx-auto max-w-3xl p-6"
							/>
						) : loadFailed ? (
							<LoadFailed
								title="This view did not load"
								onRetry={() => setLoadAttempt((value) => value + 1)}
							/>
						) : (
							<div className="p-6 text-sm text-muted-foreground">
								Loading preview…
							</div>
						)
					) : mode === "rich" ? (
						richModule ? (
							<richModule.MilkdownEditor
								ref={rich}
								className="milkdown"
								localHistory
								onChange={edit}
							/>
						) : loadFailed ? (
							<LoadFailed
								title="This view did not load"
								onRetry={() => setLoadAttempt((value) => value + 1)}
							/>
						) : (
							<div className="p-6 text-sm text-muted-foreground">
								Loading editor…
							</div>
						)
					) : codeModule ? (
						<codeModule.CodeMirrorEditor
							ref={code}
							localText={file.text}
							vimEnabled={mode === "vim"}
							spellcheck={false}
							className="codemirror h-full font-mono"
							onChange={edit}
						/>
					) : loadFailed ? (
						<LoadFailed
							title="This view did not load"
							onRetry={() => setLoadAttempt((value) => value + 1)}
						/>
					) : (
						<div className="p-6 text-sm text-muted-foreground">
							Loading editor…
						</div>
					)}
				</div>
			)}
			<AskHost />
		</main>
	);
}
