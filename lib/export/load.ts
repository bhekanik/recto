import { lazyModule } from "@/lib/loading/lazy-module";

export const exportHtml = lazyModule(() => import("./html"));
export const exportFile = lazyModule(() => import("./file"));
export const exportDocx = lazyModule(() => import("./docx"));
