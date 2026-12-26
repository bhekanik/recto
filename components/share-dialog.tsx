"use client";

import { useMutation } from "convex/react";
import { Check, Copy, UserMinus } from "lucide-react";
import { type FormEvent, type RefObject, useRef, useState } from "react";

import { QueryFailed } from "@/components/query-failed";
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
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { webDocumentURL } from "@/lib/handoff/document-link";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import { cn } from "@/lib/utils";

type GranteeRole = "commenter" | "suggester";

const ROLE_OPTIONS: { value: GranteeRole; label: string; hint: string }[] = [
	{ value: "commenter", label: "Comment", hint: "Can add comments" },
	{
		value: "suggester",
		label: "Suggest",
		hint: "Can comment and suggest edits",
	},
];

type Removal = { shareId: Id<"documentShares">; email: string };

type ShareDialogProps = {
	documentId: Id<"documents"> | null;
	title: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
};

export function ShareDialog({
	documentId,
	title,
	open,
	onOpenChange,
}: ShareDialogProps) {
	const emailRef = useRef<HTMLInputElement>(null);
	const [removal, setRemoval] = useState<Removal | null>(null);
	const [confirming, setConfirming] = useState(false);

	if (!documentId) return null;

	return (
		<>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent
					initialFocus={emailRef}
					className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
				>
					<div className="pr-[var(--space-6)]">
						<DialogTitle className="leading-snug text-balance">
							Share “{title}”
						</DialogTitle>
						<p className="mt-[var(--space-2)] text-pretty text-[var(--color-ink-secondary)]">
							Add someone’s email, then send them the link. They sign in with
							that address to open it.
						</p>
					</div>
					<ShareForm documentId={documentId} emailRef={emailRef} />
					<PeopleWithAccess
						documentId={documentId}
						onRemove={(next) => {
							setRemoval(next);
							setConfirming(true);
						}}
					/>
				</DialogContent>
			</Dialog>
			<RemoveAccessDialog
				key={removal?.shareId}
				target={removal}
				open={open && confirming}
				onClose={() => setConfirming(false)}
			/>
		</>
	);
}

type ShareFormProps = {
	documentId: Id<"documents">;
	emailRef: RefObject<HTMLInputElement | null>;
};

function ShareForm({ documentId, emailRef }: ShareFormProps) {
	const { data: shares } = useLiveQuery(api.review.listShares, { documentId });
	const addShare = useMutation(api.review.addShare);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<GranteeRole>("suggester");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sharedWith, setSharedWith] = useState<string | null>(null);
	const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
		"idle",
	);
	const link = webDocumentURL(window.location.origin, documentId);
	const hasAccess = shares?.some(
		(share) => share.granteeEmail === sharedWith?.toLowerCase(),
	);

	const handleShare = async (event: FormEvent) => {
		event.preventDefault();
		if (pending) return;
		const trimmed = email.trim();
		if (!trimmed || !emailRef.current?.checkValidity()) {
			setError("Enter a full email address, such as name@example.com.");
			emailRef.current?.focus();
			return;
		}
		setPending(true);
		setError(null);
		setSharedWith(null);
		try {
			await addShare({ documentId, email: trimmed, role });
			setEmail("");
			setSharedWith(trimmed);
			setCopyState("idle");
		} catch {
			setError(
				`${trimmed} was not added. Check that it isn’t your own address and that you’re online, then try again.`,
			);
		} finally {
			setPending(false);
		}
	};

	const handleCopy = async () => {
		try {
			await navigator.clipboard.writeText(link);
			setCopyState("copied");
		} catch {
			setCopyState("failed");
		}
	};

	return (
		<form
			noValidate
			onSubmit={(event) => void handleShare(event)}
			className="flex flex-col gap-[var(--space-3)]"
		>
			<div className="flex flex-col gap-[var(--space-2)]">
				<Label htmlFor="share-email">Email</Label>
				<Input
					ref={emailRef}
					id="share-email"
					type="email"
					autoComplete="off"
					placeholder="name@example.com"
					value={email}
					aria-invalid={error !== null}
					aria-describedby={error ? "share-error" : undefined}
					onChange={(event) => setEmail(event.target.value)}
				/>
				{error && (
					<p
						id="share-error"
						role="alert"
						className="text-[var(--color-danger)]"
					>
						{error}
					</p>
				)}
			</div>

			<fieldset className="grid grid-cols-2 gap-[var(--space-2)]">
				<legend className="sr-only">What they can do</legend>
				{ROLE_OPTIONS.map((option) => {
					const selected = role === option.value;
					return (
						<label
							key={option.value}
							className={cn(
								"cursor-pointer rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] transition-colors duration-[var(--motion-fast)] has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
								selected
									? "border-[var(--color-accent)] bg-[var(--color-accent-wash)]"
									: "border-[var(--color-line)] hover:bg-[var(--color-bg-hover)]",
							)}
						>
							<input
								type="radio"
								name="share-role"
								value={option.value}
								checked={selected}
								onChange={() => setRole(option.value)}
								className="sr-only"
							/>
							<span className="block font-medium text-[var(--color-ink-primary)]">
								{option.label}
							</span>
							<span className="block text-[var(--color-ink-secondary)]">
								{option.hint}
							</span>
						</label>
					);
				})}
			</fieldset>

			<p className="text-pretty text-[var(--color-ink-secondary)]">
				Assist is off while a document is shared.
			</p>

			<div className="flex items-center justify-end gap-[var(--space-2)]">
				<Button
					type="button"
					variant="outline"
					onClick={() => void handleCopy()}
				>
					{copyState === "copied" ? (
						<Check aria-hidden />
					) : (
						<Copy aria-hidden />
					)}
					{copyState === "copied" ? "Link copied" : "Copy link"}
				</Button>
				<Button type="submit" disabled={pending}>
					{pending ? "Sharing…" : "Share"}
				</Button>
			</div>
			<div role="status" className="empty:hidden">
				{hasAccess && (
					<p className="text-pretty text-[var(--color-ink-primary)]">
						{sharedWith} now has access. Recto doesn’t send an email, so copy
						the link and send it to them.
					</p>
				)}
				{copyState === "failed" && (
					<p className="break-all text-[var(--color-ink-primary)] select-all">
						{link}
					</p>
				)}
			</div>
		</form>
	);
}

type PeopleWithAccessProps = {
	documentId: Id<"documents">;
	onRemove: (removal: Removal) => void;
};

function PeopleWithAccess({ documentId, onRemove }: PeopleWithAccessProps) {
	const {
		data: shares,
		error,
		retry,
	} = useLiveQuery(api.review.listShares, { documentId });

	return (
		<section aria-labelledby="share-people">
			<h3
				id="share-people"
				className="font-medium text-[var(--color-ink-primary)]"
			>
				People with access
			</h3>
			{error && (
				<div className="mt-[var(--space-2)]">
					<QueryFailed onRetry={retry}>
						{shares?.length
							? "This list may be out of date."
							: "Recto could not check who has access."}
					</QueryFailed>
				</div>
			)}
			{error && !shares?.length ? null : shares === undefined ? (
				<p className="mt-[var(--space-2)] text-[var(--color-ink-secondary)]">
					Loading…
				</p>
			) : shares.length === 0 ? (
				<p className="mt-[var(--space-2)] text-[var(--color-ink-secondary)]">
					Only you can see this document.
				</p>
			) : (
				<ul className="mt-[var(--space-1)] flex flex-col">
					{shares.map((share) => (
						<li
							key={share._id}
							className="flex items-center gap-[var(--space-3)] py-[var(--space-2)]"
						>
							<div className="min-w-0 flex-1">
								<span className="block truncate text-[var(--color-ink-primary)]">
									{share.granteeEmail}
								</span>
								<span className="block text-[var(--color-ink-secondary)]">
									{share.role === "suggester"
										? "Can suggest edits"
										: "Can comment"}
								</span>
							</div>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								aria-label={`Remove ${share.granteeEmail}`}
								onClick={() =>
									onRemove({ shareId: share._id, email: share.granteeEmail })
								}
							>
								<UserMinus aria-hidden />
								Remove
							</Button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

type RemoveAccessDialogProps = {
	target: Removal | null;
	open: boolean;
	onClose: () => void;
};

function RemoveAccessDialog({
	target,
	open,
	onClose,
}: RemoveAccessDialogProps) {
	const revokeShare = useMutation(api.review.revokeShare);
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);

	const handleRemove = async () => {
		if (!target || pending) return;
		setPending(true);
		setFailed(false);
		try {
			await revokeShare({ shareId: target.shareId });
			onClose();
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		}
	};

	return (
		<AlertDialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !pending) onClose();
			}}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Remove access?</AlertDialogTitle>
					<AlertDialogDescription className="break-words">
						{target?.email} loses access to this document now. The comments and
						suggestions they already made stay here.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{failed && (
					<p role="alert" className="text-sm text-[var(--color-danger)]">
						They still have access. Check that you’re online, then try again.
					</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel variant="ghost" disabled={pending}>
						Cancel
					</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						disabled={pending}
						onClick={() => void handleRemove()}
					>
						{pending ? "Removing…" : "Remove access"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
