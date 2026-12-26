export type ToastKind = "info" | "success" | "error";

export type ToastAction = { label: string; run: () => void };

export type ToastOptions = { action?: ToastAction; tag?: string };

export type ToastDetail = ToastOptions & {
	id: string;
	message: string;
	kind: ToastKind;
};

/** Emit a transient toast (rendered by <Toaster/>; announced via a live region). */
export function toast(
	message: string,
	kind: ToastKind = "info",
	options: ToastOptions = {},
): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<ToastDetail>("recto:toast", {
			detail: { id: crypto.randomUUID(), message, kind, ...options },
		}),
	);
}
