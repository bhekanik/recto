import { ConvexReactClient, type ConvexReactClientOptions } from "convex/react";
import { getFunctionName } from "convex/server";

import { api } from "@/convex/_generated/api";

const KEPT_IN_THIS_BROWSER: ReadonlySet<string> = new Set([
	getFunctionName(api.workspaces.saveForDevice),
	getFunctionName(api.settings.save),
]);

export function createConvexClient(
	address: string,
	options?: ConvexReactClientOptions,
): ConvexReactClient {
	const client = new ConvexReactClient(address, {
		...options,
		unsavedChangesWarning: false,
	});
	let unanswered = 0;
	const settle = () => {
		unanswered -= 1;
	};
	const track = <T>(request: Promise<T>): Promise<T> => {
		unanswered += 1;
		void request.then(settle, settle);
		return request;
	};
	const mutate = client.mutation.bind(client);
	const act = client.action.bind(client);
	const mutation: typeof client.mutation = (reference, ...rest) => {
		const request = mutate(reference, ...rest);
		return KEPT_IN_THIS_BROWSER.has(getFunctionName(reference))
			? request
			: track(request);
	};
	const action: typeof client.action = (reference, ...rest) =>
		track(act(reference, ...rest));
	Object.assign(client, { mutation, action });

	if (typeof window !== "undefined") {
		window.addEventListener("beforeunload", (event) => {
			if (unanswered === 0) return;
			event.preventDefault();
			event.returnValue = "";
		});
	}
	return client;
}
