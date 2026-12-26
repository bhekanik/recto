import { lazyModule } from "@/lib/loading/lazy-module";

export const proseAnalysis = lazyModule(() => import("./analyze"));
