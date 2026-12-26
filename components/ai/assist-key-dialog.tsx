"use client";

import { useAction, useMutation } from "convex/react";
import { type FormEvent, type RefObject, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/convex/_generated/api";
import { aiErrorCode } from "@/lib/ai/explain-error";
import { toast } from "@/lib/ui/toast";

type AssistKeyDialogProps = {
	open: boolean;
	savedLast4: string | null;
	returnFocus: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
};

export function AssistKeyDialog({
	open,
	savedLast4,
	returnFocus,
	onOpenChange,
}: AssistKeyDialogProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				initialFocus={inputRef}
				finalFocus={() => returnFocus() ?? true}
				className="sm:max-w-md"
			>
				<div className="pr-[var(--space-6)]">
					<DialogTitle className="leading-snug text-balance">
						{savedLast4 ? "Your OpenRouter key" : "Add your OpenRouter key"}
					</DialogTitle>
					<p className="mt-[var(--space-2)] text-pretty text-[var(--color-ink-secondary)]">
						{savedLast4
							? `Assist uses the key that ends in ${savedLast4}. Paste a new key to replace it.`
							: "Assist runs on your own OpenRouter account. The key is encrypted on Recto’s server and used only for your requests."}
					</p>
				</div>
				<AssistKeyForm
					inputRef={inputRef}
					hasSavedKey={savedLast4 !== null}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function explainSaveFailure(code: string | undefined): string {
	switch (code) {
		case "invalid_ai_credential":
			return "OpenRouter did not accept this key. Check it, then try again.";
		case "ai_provider_unavailable":
			return "OpenRouter did not answer, so the key was not saved. Try again in a minute.";
		case "ai_credentials_unavailable":
			return "Recto cannot save keys right now. Try again later.";
		default:
			return "The key was not saved. Check your connection, then try again.";
	}
}

type AssistKeyFormProps = {
	inputRef: RefObject<HTMLInputElement | null>;
	hasSavedKey: boolean;
	onDone: () => void;
};

function AssistKeyForm({ inputRef, hasSavedKey, onDone }: AssistKeyFormProps) {
	const saveKey = useAction(api.ai.credentials.saveKey);
	const removeKey = useMutation(api.ai.credentials.remove);
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState<"save" | "remove" | null>(null);
	const [error, setError] = useState<string | null>(null);

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		if (!key.trim()) {
			setError("Paste your key first.");
			inputRef.current?.focus();
			return;
		}
		setBusy("save");
		setError(null);
		try {
			const result = await saveKey({ apiKey: key.trim() });
			if (!result.saved) {
				setError(
					"Your key was changed in another window at the same time, so this one was not saved. Try again to use this key.",
				);
				return;
			}
			toast("Key saved. Assist is ready.", "success");
			onDone();
		} catch (cause) {
			setError(explainSaveFailure(aiErrorCode(cause)));
		} finally {
			setBusy(null);
		}
	};

	const remove = async () => {
		setBusy("remove");
		setError(null);
		try {
			await removeKey({});
			toast("Key removed from Recto.", "success");
			onDone();
		} catch {
			setError("The key was not removed. Try again.");
		} finally {
			setBusy(null);
		}
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void save(event)}
			className="flex flex-col gap-[var(--space-3)]"
		>
			<div className="flex flex-col gap-[var(--space-2)]">
				<Label htmlFor="assist-key">OpenRouter key</Label>
				<Input
					ref={inputRef}
					id="assist-key"
					type="password"
					autoComplete="off"
					placeholder="sk-or-…"
					value={key}
					aria-invalid={error !== null}
					aria-describedby={error ? "assist-key-error" : undefined}
					onChange={(event) => setKey(event.target.value)}
				/>
				{error && (
					<p
						id="assist-key-error"
						role="alert"
						className="text-[var(--color-danger)]"
					>
						{error}
					</p>
				)}
			</div>
			<div className="flex items-center gap-[var(--space-2)]">
				<a
					href="https://openrouter.ai/keys"
					target="_blank"
					rel="noreferrer"
					className="mr-auto underline underline-offset-4"
				>
					Get a key
				</a>
				{hasSavedKey && (
					<Button
						type="button"
						variant="outline"
						disabled={busy !== null}
						onClick={() => void remove()}
					>
						{busy === "remove" ? "Removing…" : "Remove key"}
					</Button>
				)}
				<Button type="submit" disabled={busy !== null}>
					{busy === "save" ? "Saving…" : "Save key"}
				</Button>
			</div>
		</form>
	);
}
