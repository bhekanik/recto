"use client";

import { useAuth } from "@clerk/nextjs";
import { useAction, useConvex } from "convex/react";
import { useCallback, useEffect, useState } from "react";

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
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import { rememberOwnDocuments } from "@/lib/studio/account-data";

/** What the writer has to type. Not "yes" — it must be hard to type by reflex. */
const CONFIRMATION_PHRASE = "delete my account";

const UNFINISHED_MESSAGE =
	"Your account was not fully deleted. If deletion had already started, it can't be stopped and will continue in the background. Try again to finish it now.";

type DeleteAccountDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Called once the account is gone, to send the browser somewhere. */
	onDeleted: () => void;
};

/**
 * Permanent account deletion (App Store guideline 5.1.1(v), which the native
 * apps must satisfy and which reuses this same `account.deleteEverything`
 * action).
 *
 * Deliberately unlike every other dialog in the studio: a typed confirmation
 * rather than a button, an explicit list of what goes, and no "are you sure?"
 * second step — one accurate warning the writer has to read in order to type
 * the phrase beats two dismissible ones.
 */
export function DeleteAccountDialog({
	open,
	onOpenChange,
	onDeleted,
}: DeleteAccountDialogProps) {
	const deleteEverything = useAction(api.account.deleteEverything);
	const convex = useConvex();
	const { userId } = useAuth();

	const [phrase, setPhrase] = useState("");
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);

	const handleOpenChange = useCallback(
		(nextOpen: boolean) => {
			// The account may be partly deleted. Keep the progress state visible until
			// the action finishes or returns an error the writer can act on.
			if (!nextOpen && pending) return;
			onOpenChange(nextOpen);
		},
		[pending, onOpenChange],
	);

	useEffect(() => {
		if (open) {
			setPhrase("");
			setFailed(false);
		}
	}, [open]);

	const confirmed = phrase.trim().toLowerCase() === CONFIRMATION_PHRASE;

	const handleDelete = useCallback(async () => {
		if (!confirmed || pending) return;
		setPending(true);
		setFailed(false);
		try {
			if (userId) {
				const documents = await convex.query(api.documents.list, {});
				rememberOwnDocuments(
					userId,
					documents.map(({ _id }) => _id),
				);
			}
		} catch (error) {
			console.warn("Some drafts may stay on this device", error);
		}
		try {
			await deleteEverything({});
			onDeleted();
		} catch {
			setFailed(true);
			setPending(false);
		}
	}, [confirmed, pending, convex, userId, deleteEverything, onDeleted]);

	return (
		<AlertDialog open={open} onOpenChange={handleOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete account</AlertDialogTitle>

					<AlertDialogDescription>
						This deletes every document and its full edit history, your
						versions, comments and suggestions, uploaded images, writing stats,
						settings and saved layouts, then your sign-in. It cannot be undone.
						Export anything you want to keep first.
					</AlertDialogDescription>
				</AlertDialogHeader>

				<label
					htmlFor="delete-account-phrase"
					className="mt-[var(--space-5)] block text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]"
				>
					Type <strong className="font-semibold">{CONFIRMATION_PHRASE}</strong>{" "}
					to confirm.
				</label>
				<Input
					id="delete-account-phrase"
					value={phrase}
					disabled={pending}
					autoComplete="off"
					autoFocus
					onChange={(event) => setPhrase(event.target.value)}
					className="mt-[var(--space-2)]"
				/>

				{failed && (
					<p
						role="alert"
						className="mt-[var(--space-3)] text-[length:var(--text-ui-sm)] text-[var(--color-danger)]"
					>
						{UNFINISHED_MESSAGE}
					</p>
				)}

				<AlertDialogFooter>
					<AlertDialogCancel variant="ghost" disabled={pending}>
						{failed ? "Close" : "Cancel"}
					</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={!confirmed || pending}
						onClick={() => void handleDelete()}
					>
						{pending ? "Deleting…" : failed ? "Try again" : "Delete everything"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
