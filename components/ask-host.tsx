"use client";

import { useEffect, useId, useRef, useState } from "react";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	type ConfirmQuestion,
	connectAskHost,
	type PendingQuestion,
	type TextQuestion,
} from "@/lib/ui/ask";

export function AskHost() {
	const [pending, setPending] = useState<PendingQuestion | null>(null);
	useEffect(() => connectAskHost(setPending), []);
	if (!pending) return null;
	const { question, answer } = pending;
	return question.kind === "text" ? (
		<TextDialog question={question} onAnswer={answer} />
	) : (
		<ConfirmDialog question={question} onAnswer={answer} />
	);
}

function TextDialog({
	question,
	onAnswer,
}: {
	question: TextQuestion;
	onAnswer: (value: string | null) => void;
}) {
	const [value, setValue] = useState(question.initial);
	const id = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onAnswer(null);
			}}
		>
			<DialogContent
				overlayClassName="z-[110]"
				className="z-[111] border border-[var(--color-line)]"
				showCloseButton={false}
				initialFocus={inputRef}
			>
				<form
					className="grid gap-[var(--space-4)]"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						if (value.trim()) onAnswer(value.trim());
					}}
				>
					<DialogTitle>{question.title}</DialogTitle>
					<div className="grid gap-[var(--space-2)]">
						<Label htmlFor={id}>{question.label}</Label>
						<Input
							id={id}
							ref={inputRef}
							value={value}
							onFocus={(event) => event.target.select()}
							onChange={(event) => setValue(event.target.value)}
						/>
						{question.hint && (
							<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
								{question.hint}
							</p>
						)}
					</div>
					<div className="flex justify-end gap-[var(--space-2)]">
						<Button
							type="button"
							variant="ghost"
							onClick={() => onAnswer(null)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={!value.trim()}>
							{question.confirm}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function ConfirmDialog({
	question,
	onAnswer,
}: {
	question: ConfirmQuestion;
	onAnswer: (value: boolean | null) => void;
}) {
	return (
		<AlertDialog
			open
			onOpenChange={(open) => {
				if (!open) onAnswer(null);
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{question.title}</AlertDialogTitle>
					<AlertDialogDescription>
						{question.description}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => onAnswer(true)}
					>
						{question.confirm}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
