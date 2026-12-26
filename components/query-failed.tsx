import type { ReactNode } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type QueryFailedProps = { children: ReactNode; onRetry: () => void };

export function QueryFailed({ children, onRetry }: QueryFailedProps) {
	return (
		<Alert className="gap-2">
			<AlertDescription>{children}</AlertDescription>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="justify-self-start"
				onClick={onRetry}
			>
				Try again
			</Button>
		</Alert>
	);
}
