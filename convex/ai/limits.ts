import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "../_generated/api";

const CONVEX_ACTION_LIMIT_MS = 30 * MINUTE;
const SETTLEMENT_MARGIN_MS = MINUTE;
export const AI_RUN_LIFETIME_MS = CONVEX_ACTION_LIMIT_MS + SETTLEMENT_MARGIN_MS;

export const aiRateLimiter = new RateLimiter(components.rateLimiter, {
	aiRequests: {
		kind: "token bucket",
		rate: 20,
		period: MINUTE,
		capacity: 20,
	},
});
