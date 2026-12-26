import { lazyModule } from "@/lib/loading/lazy-module";

export const assistResults = lazyModule(() => import("@/components/writing"));
