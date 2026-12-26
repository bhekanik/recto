import { lazyModule } from "@/lib/loading/lazy-module";

export const exportHtml = lazyModule(() => import("./html"));
