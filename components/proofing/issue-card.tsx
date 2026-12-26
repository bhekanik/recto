"use client";

import { useEffect, useMemo, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
} from "@/components/ui/popover";
import { CHECK_PICK_EVENT, type CheckPickDetail } from "@/lib/editor/checks";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import {
	applyFix,
	closeIssue,
	openIssue,
	openNextIssue,
	useActiveCheck,
} from "@/lib/proofing/active-check";
import { dismissIssue } from "@/lib/proofing/dismissed";
import { CATEGORY_LABELS, fixLabel } from "@/lib/proofing/labels";
import type { Issue, IssueFix } from "@/lib/proofing/types";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import { toast } from "@/lib/ui/toast";

export function applyFixOrExplain(issue: Issue, fix: IssueFix): boolean {
	if (applyFix(issue, fix)) return true;
	toast("Those words changed, so nothing was replaced.", "info");
	return false;
}

export function dictionaryWord(issue: Issue): string | null {
	return issue.rule === "SpellCheck" ? issue.text.replace(/['’]s?$/, "") : null;
}

export function IssueCard({
	onRewrite,
}: {
	onRewrite?: (issue: Issue) => void;
}) {
	const { check, open } = useActiveCheck();
	const { addToDictionary, setCheckOff } = useStudioSettingsContext();
	const firstRef = useRef<HTMLButtonElement>(null);
	const issue = open
		? check?.issues.find((candidate) => candidate.id === open.id)
		: undefined;
	const surface = check?.surface ?? null;

	useEffect(() => {
		const onPick = (event: Event) =>
			openIssue((event as CustomEvent<CheckPickDetail>).detail.id, false);
		window.addEventListener(CHECK_PICK_EVENT, onPick);
		return () => window.removeEventListener(CHECK_PICK_EVENT, onPick);
	}, []);

	const isOpen = issue !== undefined;
	useEffect(() => {
		if (!isOpen) return;
		const onInput = (event: Event) => {
			if (event.target instanceof HTMLElement && event.target.isContentEditable)
				closeIssue();
		};
		document.addEventListener("beforeinput", onInput, true);
		return () => document.removeEventListener("beforeinput", onInput, true);
	}, [isOpen]);

	const issueId = issue?.id;
	const anchor = useMemo(
		() => ({
			getBoundingClientRect: () =>
				(issueId && surface?.rect(issueId)) || new DOMRect(),
			contextElement: surface?.element() ?? undefined,
		}),
		[issueId, surface],
	);

	if (!issue || !check || !open) return null;

	const word = dictionaryWord(issue);
	const goOn = () => {
		if (!open.keyboard || !openNextIssue()) {
			closeIssue();
			dispatchFocusEditor();
		}
	};

	return (
		<Popover
			open
			onOpenChange={(next, details) => {
				if (next) return;
				closeIssue();
				if (details.reason === "escape-key") dispatchFocusEditor();
			}}
		>
			<PopoverContent
				key={issue.id}
				anchor={anchor}
				align="start"
				sideOffset={6}
				initialFocus={open.keyboard ? firstRef : false}
				finalFocus={false}
				className="w-80 max-w-[calc(100vw-1rem)] gap-2 border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-3"
			>
				<PopoverTitle className="flex items-center gap-1.5 text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					<span
						aria-hidden
						className={`recto-check-dot recto-check--${issue.category}`}
					/>
					{CATEGORY_LABELS[issue.category]}
				</PopoverTitle>
				<PopoverDescription className="text-[length:var(--text-ui)] text-[var(--color-ink-primary)]">
					{issue.message}
				</PopoverDescription>
				{issue.fixes.length > 0 && (
					<div className="flex flex-wrap gap-1.5">
						{issue.fixes.map((fix, index) => (
							<Button
								key={`${fix.from}:${fix.to}:${fix.text}`}
								ref={index === 0 ? firstRef : undefined}
								size="sm"
								variant={index === 0 ? "default" : "outline"}
								className="h-auto min-h-7 max-w-full whitespace-normal text-left"
								onClick={() => {
									applyFixOrExplain(issue, fix);
									goOn();
								}}
							>
								{fixLabel(fix)}
							</Button>
						))}
					</div>
				)}
				<div className="flex flex-wrap gap-1 border-t border-[var(--color-line)] pt-2">
					<Button
						ref={issue.fixes.length === 0 ? firstRef : undefined}
						size="xs"
						variant="ghost"
						onClick={() => {
							const next = open.keyboard && openNextIssue();
							dismissIssue(check.documentId, issue.key);
							if (next) return;
							closeIssue();
							dispatchFocusEditor();
						}}
					>
						Dismiss
					</Button>
					{word && (
						<Button
							size="xs"
							variant="ghost"
							onClick={() => {
								addToDictionary(word);
								goOn();
							}}
						>
							Add to dictionary
						</Button>
					)}
					{onRewrite && !word && (
						<Button
							size="xs"
							variant="ghost"
							onClick={() => {
								closeIssue();
								onRewrite(issue);
							}}
						>
							Suggest rewrites
						</Button>
					)}
					{issue.rule !== "SpellCheck" && (
						<Button
							size="xs"
							variant="ghost"
							onClick={() => {
								setCheckOff(issue.rule, true);
								goOn();
							}}
						>
							Turn off this check
						</Button>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
