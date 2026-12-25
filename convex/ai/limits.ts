import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

export { AI_RUN_LIFETIME_MS } from "./runLifetime";

export const aiRateLimiter = new RateLimiter(components.rateLimiter, {
	aiRequests: {
		kind: "token bucket",
		rate: 20,
		period: MINUTE,
		capacity: 20,
	},
});
