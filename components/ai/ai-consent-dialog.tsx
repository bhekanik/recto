"use client";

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

export function AiConsentDialog(props: {
	open: boolean;
	busy: boolean;
	error: string | null;
	onOpenChange: (open: boolean) => void;
	onAccept: () => void;
}) {
	return (
		<AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Turn on Assist?</AlertDialogTitle>
					<AlertDialogDescription>
						Assist uses AI models to rewrite, review and find related passages.
						Recto sends the text you select, or your draft, to OpenRouter and
						the company that runs the model. The full text sent and the full
						reply also go to LangSmith, where Recto traces problems and tests
						quality. Assist uses your own OpenRouter key if you saved one.
						Otherwise it uses Recto’s key, if your account has access to it. You
						can turn Assist off later.
					</AlertDialogDescription>
				</AlertDialogHeader>
				{props.error && (
					<p role="alert" className="text-sm text-destructive">
						{props.error}
					</p>
				)}
				<AlertDialogFooter>
					<AlertDialogCancel disabled={props.busy}>Decline</AlertDialogCancel>
					<AlertDialogAction disabled={props.busy} onClick={props.onAccept}>
						{props.busy ? "Turning on…" : "Accept and turn on"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
