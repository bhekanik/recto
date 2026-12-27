import { lazyModule } from "@/lib/loading/lazy-module";

export const studioDialogs = lazyModule(
	() => import("@/components/studio-dialogs"),
);

export const studioMenus = lazyModule(
	() => import("@/components/studio-menus"),
);

export const studioPanels = lazyModule(
	() => import("@/components/studio-panels"),
);

export function loadStudioUi() {
	return Promise.allSettled([
		studioDialogs.load(),
		studioMenus.load(),
		studioPanels.load(),
	]);
}
