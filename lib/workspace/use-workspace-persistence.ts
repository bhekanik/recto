"use client";

import { useMutation } from "convex/react";
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { useDebouncedCallback } from "use-debounce";

import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { FOCUS_PANE_EVENT } from "@/lib/events";
import { isDocumentListLink } from "@/lib/handoff/document-link";
import { useLiveQuery } from "@/lib/live-query/use-live-query";
import type { Mode } from "@/lib/modes/types";
import { writeAccountItem } from "@/lib/studio/account-storage";
import { createDefaultWorkspace } from "./defaults";
import { getDeviceId, WEB_DEVICE_CLASS } from "./device";
import {
	closePane,
	mergeViewStateFromMap,
	parsePaneTree,
	reconcileDanglingDocs,
	type SplitPaneResult,
	serializeWorkspace,
	setPaneDocument,
	setPaneMode,
	setPaneViewState,
	splitPane,
	updateSplitSizes,
} from "./operations";
import {
	collectLeaves,
	findLeaf,
	focusDirectional,
	nextPaneId,
	prevPaneId,
	type SpatialDirection,
} from "./queries";
import type { PaneTree, PaneViewState, WorkspaceState } from "./types";

/** Move keyboard focus into a pane's editor after a layout-driven focus change. */
function emitFocusPane(paneId: string): void {
	if (typeof window === "undefined") return;
	requestAnimationFrame(() => {
		window.dispatchEvent(
			new CustomEvent(FOCUS_PANE_EVENT, { detail: { paneId } }),
		);
	});
}

export const WORKSPACE_DEBOUNCE_MS = 500;
export const VIEW_STATE_DEBOUNCE_MS = 2000;

/** The layout this browser changed last, kept until the server has it. */
export const unsavedLayoutKey = (userId: string) =>
	`recto:unsaved-layout:${userId}`;

function readUnsavedLayout(userId: string): string | null {
	try {
		return window.localStorage.getItem(unsavedLayoutKey(userId));
	} catch {
		return null;
	}
}

function layoutJson(state: WorkspaceState): string {
	const payload = serializeWorkspace(state.paneTree);
	return JSON.stringify({
		paneTree: payload.paneTree,
		openDocumentIds: payload.openDocumentIds,
		activePaneId: state.activePaneId,
		perPaneViewState: payload.perPaneViewState,
	});
}

/**
 * What changed: panes changed by the writer, the place in a pane, a document
 * that a link opened, or one that Recto chose.
 */
type LayoutChange = "structure" | "viewState" | "link" | "fallback";

function panesOf(tree: PaneTree): string {
	return JSON.stringify(tree, (key, value) =>
		key === "viewState" || key === "mode" ? undefined : value,
	);
}

type UseWorkspacePersistenceArgs = {
	enabled: boolean;
	userId: string | null;
	/** Own and shared documents; null until both lists have loaded. */
	validDocumentIds: Set<string> | null;
	/** A list failed, so the stored panes open without a check against it. */
	canOpenUnlisted?: boolean;
};

/** The stored layout, whichever row it came from. */
type StoredLayout = {
	paneTree: string;
	activePaneId: string;
	perPaneViewState: string;
};

/**
 * Parse a device row's `json` blob; null when it is unusable. The server stores
 * it opaquely, so this is an untrusted string: narrowed from `unknown` rather
 * than cast, and a bad blob costs the layout, not the session.
 */
function parseStoredLayout(json: string): StoredLayout | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const { paneTree, activePaneId, perPaneViewState } = parsed as Record<
		keyof StoredLayout,
		unknown
	>;
	if (
		typeof paneTree !== "string" ||
		typeof activePaneId !== "string" ||
		typeof perPaneViewState !== "string"
	) {
		return null;
	}
	return { paneTree, activePaneId, perPaneViewState };
}

export function useWorkspacePersistence({
	enabled,
	userId,
	validDocumentIds,
	canOpenUnlisted = false,
}: UseWorkspacePersistenceArgs) {
	// Read on mount, not at module scope: this hook renders on the server first,
	// where there is no localStorage to mint an id in.
	const [deviceId, setDeviceId] = useState<string | null>(null);
	useEffect(() => {
		setDeviceId(getDeviceId());
	}, []);

	const deviceRow = useLiveQuery(
		api.workspaces.getForDevice,
		enabled && deviceId ? { deviceId } : "skip",
	);
	const { data: deviceWorkspace } = deviceRow;
	// One-time migration read: only when this device has no row of its own does
	// the old shared row matter, and only to seed from. Nothing writes it back.
	const legacyRow = useLiveQuery(
		api.workspaces.get,
		enabled && deviceWorkspace === null ? {} : "skip",
	);
	const { data: legacyWorkspace } = legacyRow;
	const isLayoutUnread =
		deviceWorkspace === undefined ||
		(deviceWorkspace === null && legacyWorkspace === undefined);
	const isLayoutStuck = deviceRow.isStuck || legacyRow.isStuck;
	/**
	 * The panes shown because the stored layout could not be read, as Recto made
	 * them. Null once a layout is read or the writer changes the panes. Until
	 * then nothing is saved, and the stored layout takes their place when it
	 * loads.
	 */
	const standInRef = useRef<string | null>(null);
	/** The document in the stand-in was opened by a link or typed in. */
	const isInUseRef = useRef(false);
	const saveWorkspace = useMutation(api.workspaces.saveForDevice);

	const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
	const [hydrated, setHydrated] = useState(false);
	const hydratedRef = useRef(false);
	const workspaceRef = useRef(workspace);
	workspaceRef.current = workspace;
	const deviceIdRef = useRef(deviceId);
	deviceIdRef.current = deviceId;

	const persist = useCallback(
		async (state: WorkspaceState) => {
			const currentDeviceId = deviceIdRef.current;
			if (!currentDeviceId || standInRef.current !== null) return;
			const json = layoutJson(state);
			await saveWorkspace({
				deviceId: currentDeviceId,
				deviceClass: WEB_DEVICE_CLASS,
				json,
			});
			if (userId && readUnsavedLayout(userId) === json)
				writeAccountItem(userId, unsavedLayoutKey(userId), null);
		},
		[saveWorkspace, userId],
	);

	const debouncedPersist = useDebouncedCallback((state: WorkspaceState) => {
		void persist(state);
	}, WORKSPACE_DEBOUNCE_MS);

	const debouncedViewStatePersist = useDebouncedCallback(
		(state: WorkspaceState) => {
			void persist(state);
		},
		VIEW_STATE_DEBOUNCE_MS,
	);

	const scheduleSave = useCallback(
		(state: WorkspaceState, kind: LayoutChange = "structure") => {
			if (standInRef.current !== null) {
				const panes = panesOf(state.paneTree);
				if (kind === "link") isInUseRef.current = true;
				if (kind === "link" || kind === "fallback") standInRef.current = panes;
				if (standInRef.current === panes) return;
				standInRef.current = null;
			}
			if (userId)
				writeAccountItem(userId, unsavedLayoutKey(userId), layoutJson(state));
			if (kind === "viewState") {
				debouncedViewStatePersist(state);
			} else {
				debouncedViewStatePersist.cancel();
				debouncedPersist(state);
			}
		},
		[userId, debouncedPersist, debouncedViewStatePersist],
	);

	const flushSave = useCallback(async () => {
		debouncedPersist.flush();
		debouncedViewStatePersist.flush();
		const state = workspaceRef.current;
		if (state) await persist(state);
	}, [debouncedPersist, debouncedViewStatePersist, persist]);

	useEffect(() => {
		if (!enabled) return;
		if (hydratedRef.current && (standInRef.current === null || isLayoutUnread))
			return;
		if (!validDocumentIds && !canOpenUnlisted) return;
		// Still waiting on this device's row, or on the legacy row it would
		// migrate from.
		if (isLayoutUnread && !isLayoutStuck) return;

		const isAtList = isDocumentListLink();

		const unsaved = userId ? readUnsavedLayout(userId) : null;
		const kept = unsaved === null ? null : parseStoredLayout(unsaved);
		const stored: StoredLayout | null =
			kept ??
			(deviceWorkspace
				? parseStoredLayout(deviceWorkspace.json)
				: (legacyWorkspace ?? null));

		const standIn = hydratedRef.current ? workspaceRef.current : null;
		const finish = (state: WorkspaceState) => {
			const isStandIn = isLayoutUnread && kept === null;
			standInRef.current = isStandIn ? panesOf(state.paneTree) : null;
			setWorkspace(state);
			if (kept || isAtList || standIn) scheduleSave(state);
			hydratedRef.current = true;
			setHydrated(true);
		};

		let tree =
			stored === null || isAtList ? null : parsePaneTree(stored.paneTree);
		if (stored === null || !tree) {
			finish(standIn ?? createDefaultWorkspace());
			return;
		}

		try {
			const viewMap = JSON.parse(stored.perPaneViewState) as Record<
				string,
				{ mode: Mode; viewState: PaneViewState }
			>;
			tree = mergeViewStateFromMap(tree, viewMap);
		} catch {
			// paneTree wins; ignore malformed view state
		}

		if (validDocumentIds) tree = reconcileDanglingDocs(tree, validDocumentIds);

		const leaves = collectLeaves(tree);
		const activePaneId = leaves.some((l) => l.paneId === stored.activePaneId)
			? stored.activePaneId
			: (leaves[0]?.paneId ?? createDefaultWorkspace().activePaneId);
		const documentId = getActiveLeaf(standIn)?.documentId;
		if (!documentId || !isInUseRef.current) {
			finish({ paneTree: tree, activePaneId });
			return;
		}
		const open = leaves.find((leaf) => leaf.documentId === documentId);
		if (!open) tree = setPaneDocument(tree, activePaneId, documentId);
		const paneId = open?.paneId ?? activePaneId;
		finish({ paneTree: tree, activePaneId: paneId });
		emitFocusPane(paneId);
	}, [
		enabled,
		userId,
		deviceWorkspace,
		legacyWorkspace,
		isLayoutUnread,
		isLayoutStuck,
		validDocumentIds,
		canOpenUnlisted,
		scheduleSave,
	]);

	useEffect(() => {
		const onInput = ({ target }: Event) => {
			if (target instanceof Element && target.closest("[data-pane-id]"))
				isInUseRef.current = true;
		};
		window.addEventListener("beforeinput", onInput, true);
		return () => window.removeEventListener("beforeinput", onInput, true);
	}, []);

	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === "hidden") {
				void flushSave();
			}
		};
		const onUnload = () => {
			void flushSave();
		};
		window.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("beforeunload", onUnload);
		return () => {
			window.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("beforeunload", onUnload);
		};
	}, [flushSave]);

	useEffect(() => {
		return () => {
			debouncedPersist.flush();
			debouncedViewStatePersist.flush();
		};
	}, [debouncedPersist, debouncedViewStatePersist]);

	return {
		workspace,
		setWorkspace,
		scheduleSave,
		flushSave,
		isHydrated: hydrated,
		loading: enabled && !hydrated,
	};
}

export type WorkspaceActions = {
	setActivePane: (paneId: string) => void;
	splitActivePane: (
		direction: "vertical" | "horizontal",
	) => SplitPaneResult | null;
	closeActivePane: () => void;
	closePane: (paneId: string) => void;
	setPaneDocument: (
		paneId: string,
		documentId: Id<"documents"> | null,
		change?: "link" | "fallback",
	) => void;
	setPaneMode: (paneId: string, mode: Mode) => void;
	setPaneViewState: (paneId: string, viewState: PaneViewState) => void;
	updateSplitSizes: (splitId: string, sizes: number[]) => void;
	focusNextPane: () => void;
	focusPrevPane: () => void;
	focusDirection: (direction: SpatialDirection) => void;
	replaceWorkspace: (tree: PaneTree, activePaneId: string) => void;
};

export function createWorkspaceActions(
	_getWorkspace: () => WorkspaceState | null,
	setWorkspace: Dispatch<SetStateAction<WorkspaceState | null>>,
	scheduleSave: (state: WorkspaceState, kind?: LayoutChange) => void,
): WorkspaceActions {
	const commit = (
		updater: (current: WorkspaceState) => WorkspaceState,
		kind: LayoutChange = "structure",
	) => {
		setWorkspace((current) => {
			if (!current) return current;
			const next = updater(current);
			scheduleSave(next, kind);
			return next;
		});
	};

	return {
		setActivePane: (paneId) => {
			commit((current) => ({ ...current, activePaneId: paneId }));
		},
		splitActivePane: (direction) => {
			let result: SplitPaneResult | null = null;
			commit((current) => {
				result = splitPane(current.paneTree, current.activePaneId, direction);
				if (!result) return current;
				return {
					paneTree: result.tree,
					activePaneId: result.newPaneId,
				};
			});
			return result;
		},
		closeActivePane: () => {
			commit((current) => {
				const closed = closePane(
					current.paneTree,
					current.activePaneId,
					current.activePaneId,
				);
				return {
					paneTree: closed.tree,
					activePaneId: closed.activePaneId,
				};
			});
		},
		closePane: (paneId) => {
			commit((current) => {
				const closed = closePane(
					current.paneTree,
					paneId,
					current.activePaneId,
				);
				return {
					paneTree: closed.tree,
					activePaneId: closed.activePaneId,
				};
			});
		},
		setPaneDocument: (paneId, documentId, change) => {
			commit(
				(current) => ({
					...current,
					paneTree: setPaneDocument(current.paneTree, paneId, documentId),
				}),
				change,
			);
		},
		setPaneMode: (paneId, mode) => {
			commit((current) => ({
				...current,
				paneTree: setPaneMode(current.paneTree, paneId, mode),
			}));
		},
		setPaneViewState: (paneId, viewState) => {
			commit(
				(current) => ({
					...current,
					paneTree: setPaneViewState(current.paneTree, paneId, viewState),
				}),
				"viewState",
			);
		},
		updateSplitSizes: (splitId, sizes) => {
			commit((current) => ({
				...current,
				paneTree: updateSplitSizes(current.paneTree, splitId, sizes),
			}));
		},
		focusNextPane: () => {
			commit((current) => {
				const target = nextPaneId(current.paneTree, current.activePaneId);
				emitFocusPane(target);
				return { ...current, activePaneId: target };
			});
		},
		focusPrevPane: () => {
			commit((current) => {
				const target = prevPaneId(current.paneTree, current.activePaneId);
				emitFocusPane(target);
				return { ...current, activePaneId: target };
			});
		},
		focusDirection: (direction) => {
			commit((current) => {
				const spatial = focusDirectional(current.activePaneId, direction);
				const target =
					spatial ??
					(direction === "right" || direction === "down"
						? nextPaneId(current.paneTree, current.activePaneId)
						: prevPaneId(current.paneTree, current.activePaneId));
				if (target === current.activePaneId) return current;
				emitFocusPane(target);
				return { ...current, activePaneId: target };
			});
		},
		replaceWorkspace: (tree, activePaneId) => {
			commit(() => ({ paneTree: tree, activePaneId }));
		},
	};
}

export function getActiveLeaf(workspace: WorkspaceState | null) {
	if (!workspace) return null;
	return findLeaf(workspace.paneTree, workspace.activePaneId);
}
