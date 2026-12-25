import type { HistoryController } from "@/lib/history/use-document-history";
import { askText } from "@/lib/ui/ask";
import { toast } from "@/lib/ui/toast";

export async function saveVersion(history: HistoryController): Promise<void> {
	const label = await askText({
		title: "Save a version",
		label: "Version name",
		initial: `Version ${new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`,
		confirm: "Save version",
		hint: "You can come back to it from History.",
	});
	if (!label) return;
	try {
		await history.tagVersion(label, "manual");
		toast(`Added "${label}" to History.`, "success");
	} catch {
		toast("The version was not saved. Try again.", "error");
	}
}
