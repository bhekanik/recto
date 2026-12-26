import { lazyModule } from "@/lib/loading/lazy-module";

export const writingChecks = lazyModule(() => import("./check"));

export const writingCheckUi = lazyModule(() => import("@/components/proofing"));
