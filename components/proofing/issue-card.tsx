"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import {
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
} from "@/components/ui/popover";
import { CHECK_PICK_EVENT, type CheckPickDetail } from "@/lib/editor/checks";
import { EDITOR_CHANGE_EVENT } from "@/lib/events";
import { dispatchFocusEditor } from "@/lib/keyboard/app-shortcuts";
import {
	dictionaryWord,
	dismissWithUndo,
	editIssue,
	fixIssue,
	turnOffWithUndo,
} from "@/lib/proofing/actions";
import {
	askForRewrite,
	closeIssue,
	openNextIssue,
	pickIssue,
	setAside,
	stepIssue,
	stopRewrite,
	useActiveCheck,
} from "@/lib/proofing/active-check";
import { CATEGORY_LABELS, fixLabel } from "@/lib/proofing/labels";
import { type Issue, isCorrectness } from "@/lib/proofing/types";
import { useStudioSettingsContext } from "@/lib/studio/settings-context";
import { toast } from "@/lib/ui/toast";
import type { Rewrites } from "@/lib/writing/rewrites";
import { RewriteList, type RewriteSource } from "./rewrite-list";

const LEAVE_MS = 300;
const SETTLE_MS = 250;

export function IssueCard({ rewriting }: { rewriting?: RewriteSource }) {
	const { check, open } = useActiveCheck();
	const { addToDictionary, setCheckOff } = useStudioSettingsContext();
	const firstRef = useRef<HTMLButtonElement>(null);
	const previousRef = useRef<HTMLButtonElement>(null);
	const nextRef = useRef<HTMLButtonElement>(null);
	const focusRef = useRef<RefObject<HTMLButtonElement | null>>(firstRef);
	const issue = open
		? check?.issues.find((candidate) => candidate.id === open.id)
		: undefined;
	const surface = check?.surface ?? null;
	const [answer, setAnswer] = useState<{
		id: string;
		rewrites: Rewrites;
	} | null>(null);
	const [isAsking, setIsAsking] = useState(false);
	const [failedId, setFailedId] = useState<string | null>(null);
	const rewritingRef = useRef(rewriting);
	rewritingRef.current = rewriting;
	const wantedRef = useRef(issue);
	wantedRef.current = issue;

	const word = issue && dictionaryWord(issue);
	const canRewrite =
		issue !== undefined &&
		rewriting !== undefined &&
		rewriting.availability !== "not-owned" &&
		!word &&
		!(isCorrectness(issue.category) && issue.fixes.length > 0);
	const isRequested = open?.wantsRewrite === true;
	const isAutomatic =
		!isRequested &&
		open?.by === "click" &&
		rewriting?.availability === "ready" &&
		failedId !== issue?.id;
	const isRewriting = canRewrite && (isRequested || isAutomatic);

	const wantedId =
		isRewriting &&
		!isAsking &&
		rewriting?.availability === "ready" &&
		answer?.id !== issue?.id
			? issue?.id
			: undefined;
	useEffect(() => {
		if (!wantedId) return;
		const known =
			wantedRef.current && rewritingRef.current?.recall(wantedRef.current);
		if (known?.texts.length) {
			setAnswer({ id: wantedId, rewrites: known });
			return;
		}
		const ask = async () => {
			const wanted = wantedRef.current;
			const source = rewritingRef.current;
			if (!wanted || !source) return;
			setIsAsking(true);
			const rewrites = await source
				.ask(wanted, { isQuiet: isAutomatic })
				.finally(() => setIsAsking(false));
			if (wantedRef.current?.id !== wantedId) return;
			if (rewrites) setAnswer({ id: wantedId, rewrites });
			else {
				setFailedId(wantedId);
				stopRewrite(wantedId);
			}
		};
		const timer = setTimeout(ask, isAutomatic ? SETTLE_MS : 0);
		return () => clearTimeout(timer);
	}, [wantedId, isAutomatic]);

	const documentId = check?.documentId;
	const answerRef = useRef(answer);
	answerRef.current = answer;
	const refresh = useCallback((shown: Issue | undefined) => {
		const { current } = answerRef;
		if (!current || current.id !== shown?.id) return;
		const rewrites = rewritingRef.current?.recall(shown);
		if (!rewrites) {
			setAnswer(null);
			setFailedId(current.id);
			stopRewrite(current.id);
		} else if (rewrites.texts.join("\n") !== current.rewrites.texts.join("\n"))
			setAnswer({ id: current.id, rewrites });
	}, []);
	useEffect(() => refresh(issue), [issue, refresh]);
	useEffect(() => {
		if (!answer) return;
		const onChange = (event: Event) => {
			const { detail } = event as CustomEvent<{ documentId: string }>;
			if (detail.documentId === documentId) refresh(wantedRef.current);
		};
		window.addEventListener(EDITOR_CHANGE_EVENT, onChange);
		return () => window.removeEventListener(EDITOR_CHANGE_EVENT, onChange);
	}, [answer, documentId, refresh]);

	const openId = issue?.id;
	useEffect(() => {
		if (openId) return;
		setAnswer(null);
		setFailedId(null);
	}, [openId]);

	useEffect(() => {
		const onPick = (event: Event) => {
			pickIssue((event as CustomEvent<CheckPickDetail>).detail);
		};
		window.addEventListener(CHECK_PICK_EVENT, onPick);
		return () => window.removeEventListener(CHECK_PICK_EVENT, onPick);
	}, []);

	const isOpen = issue !== undefined;
	useEffect(() => {
		if (!isOpen) {
			focusRef.current = firstRef;
			return;
		}
		const onInput = (event: Event) => {
			if (event.target instanceof HTMLElement && event.target.isContentEditable)
				closeIssue();
		};
		document.addEventListener("beforeinput", onInput, true);
		return () => document.removeEventListener("beforeinput", onInput, true);
	}, [isOpen]);

	const isHovering = isOpen && open?.by === "hover";
	useEffect(() => {
		if (!isHovering) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const onMove = (event: MouseEvent) => {
			clearTimeout(timer);
			const isNear =
				event.target instanceof Element &&
				event.target.closest(".recto-check, [data-slot=popover-content]");
			if (!isNear) timer = setTimeout(closeIssue, LEAVE_MS);
		};
		document.addEventListener("mousemove", onMove);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("mousemove", onMove);
		};
	}, [isHovering]);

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

	const isKeyboard = open.by === "keyboard";
	const rewriteButton = canRewrite && !isRewriting && (
		<Button
			ref={issue.fixes.length === 0 ? firstRef : undefined}
			size="sm"
			variant={issue.fixes.length === 0 ? "default" : "outline"}
			onClick={() => askForRewrite(issue)}
		>
			Suggest a rewrite
		</Button>
	);
	const position = check.issues.indexOf(issue) + 1;
	const goOn = () => {
		focusRef.current = firstRef;
		if (isKeyboard && openNextIssue()) return;
		if (isKeyboard) toast("Nothing left to fix.", "info");
		closeIssue();
		dispatchFocusEditor();
	};
	const step = (by: 1 | -1) => {
		focusRef.current = by === 1 ? nextRef : previousRef;
		stepIssue(by);
	};

	return (
		<Popover
			open
			onOpenChange={(next, details) => {
				const { target } = details.event;
				const isAnswer =
					target instanceof Element && target.closest("[role=alertdialog]");
				if (next || isAnswer) return;
				closeIssue();
				if (details.reason === "escape-key") dispatchFocusEditor();
			}}
		>
			<PopoverContent
				key={issue.id}
				anchor={anchor}
				align="start"
				sideOffset={6}
				initialFocus={isKeyboard ? focusRef.current : false}
				finalFocus={false}
				className={`${isRewriting ? "w-96" : "w-80"} max-w-[calc(100vw-1rem)] gap-2 border border-[var(--color-line)] bg-[var(--color-bg-raised)] p-3`}
			>
				<div className="flex min-h-6 items-center justify-between gap-2 text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]">
					<PopoverTitle className="flex items-center gap-1.5 text-[length:var(--text-ui-sm)]">
						<span
							aria-hidden
							className={`recto-check-dot recto-check--${issue.category}`}
						/>
						{CATEGORY_LABELS[issue.category]}
					</PopoverTitle>
					{open.by !== "hover" && check.issues.length > 1 && (
						<div className="flex items-center gap-0.5">
							<Button
								ref={previousRef}
								size="icon-xs"
								variant="ghost"
								aria-label="Previous issue"
								onClick={() => step(-1)}
							>
								<ChevronLeft aria-hidden />
							</Button>
							<span className="tabular-nums">
								{position} of {check.issues.length}
							</span>
							<Button
								ref={nextRef}
								size="icon-xs"
								variant="ghost"
								aria-label="Next issue"
								onClick={() => step(1)}
							>
								<ChevronRight aria-hidden />
							</Button>
						</div>
					)}
				</div>
				<PopoverDescription className="text-[length:var(--text-ui)] text-[var(--color-ink-primary)]">
					{issue.message}
				</PopoverDescription>
				{issue.example && !isRewriting && (
					<p className="text-[length:var(--text-ui-sm)] text-[var(--color-ink-secondary)]">
						For example, “{issue.example.before}” becomes “{issue.example.after}
						”
					</p>
				)}
				{issue.fixes.length > 0 ? (
					<div className="flex flex-wrap gap-1.5">
						{issue.fixes.map((fix, index) => (
							<Button
								key={`${fix.from}:${fix.to}:${fix.text}`}
								ref={index === 0 ? firstRef : undefined}
								size="sm"
								variant={index === 0 ? "default" : "outline"}
								className="h-auto min-h-7 max-w-full whitespace-normal text-left"
								onClick={() => {
									if (!fixIssue(issue, fix))
										setAside((other) => other === issue);
									goOn();
								}}
							>
								{fixLabel(fix)}
							</Button>
						))}
						{rewriteButton}
					</div>
				) : (
					<div className="flex flex-wrap gap-1.5">
						{rewriteButton}
						<Button
							ref={canRewrite && !isRewriting ? undefined : firstRef}
							size="sm"
							variant={canRewrite ? "outline" : "default"}
							onClick={() => editIssue(issue, surface)}
						>
							Edit it
						</Button>
					</div>
				)}
				{isRewriting && (
					<RewriteList
						source={rewriting}
						takesFocus={isRequested}
						rewrites={answer?.id === issue.id ? answer.rewrites : null}
						onUse={(text) => {
							if (!answer) return;
							const current = rewriting.recall(issue) ?? answer.rewrites;
							if (!rewriting.apply(current, text)) {
								setAnswer(null);
								setFailedId(issue.id);
								stopRewrite(issue.id);
								return;
							}
							setAside((other) => other === issue);
							goOn();
						}}
					/>
				)}
				<div className="flex flex-wrap gap-1 border-t border-[var(--color-line)] pt-2">
					<Button
						size="xs"
						variant="ghost"
						onClick={() => {
							setAside((other) => other === issue);
							dismissWithUndo(check.dismissalsKey, [issue]);
							goOn();
						}}
					>
						Dismiss
					</Button>
					{word && (
						<Button
							size="xs"
							variant="ghost"
							onClick={() => {
								setAside((other) => dictionaryWord(other) === word);
								addToDictionary(word);
								goOn();
							}}
						>
							Add to dictionary
						</Button>
					)}
					{issue.rule !== "SpellCheck" && (
						<Button
							size="xs"
							variant="ghost"
							onClick={() => {
								setAside((other) => other.rule === issue.rule);
								turnOffWithUndo(issue.rule, setCheckOff);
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
