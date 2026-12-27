export const extensions = [".md", ".markdown", ".mdown", ".mkd"];

export type LocalFile = {
	name: string;
	handle?: FileSystemFileHandle;
	original: string;
	text: string;
};

export async function readLocalFile(
	file: File,
	handle?: FileSystemFileHandle,
): Promise<LocalFile> {
	if (!extensions.some((ext) => file.name.toLowerCase().endsWith(ext)))
		throw new Error("Choose a Markdown file.");
	const original = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: true,
	}).decode(await file.arrayBuffer());
	if (original.includes("\0")) throw new Error("Choose a text file.");
	return {
		name: file.name,
		handle,
		original,
		text: original.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
	};
}

export function fileContents(original: string, text: string) {
	const ending = original.match(/\r\n?|\n/)?.[0] ?? "\n";
	return (
		(original.startsWith("\uFEFF") ? "\uFEFF" : "") +
		text.replace(/\n/g, ending)
	);
}

export async function saveLocalFile(
	handle: {
		getFile(): Promise<File>;
		createWritable(): Promise<
			Pick<FileSystemWritableFileStream, "write" | "close" | "abort">
		>;
	},
	original: string,
	contents: string,
) {
	const current = await readLocalFile(await handle.getFile());
	if (current.original !== original) return false;
	const stream = await handle.createWritable();
	try {
		await stream.write(contents);
	} catch (error) {
		await stream.abort().catch(() => {});
		throw error;
	}
	await stream.close();
	return true;
}
