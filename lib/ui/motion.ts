export function prefersReducedMotion(): boolean {
	return (
		window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
	);
}

/** For `scrollIntoView`, which ignores the reduced-motion CSS. */
export function jumpBehavior(): ScrollBehavior {
	return prefersReducedMotion() ? "auto" : "smooth";
}
