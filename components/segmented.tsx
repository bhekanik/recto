"use client";

import { cn } from "@/lib/utils";

type SegmentedProps<T extends string> = {
	label: string;
	hideLabel?: boolean;
	value: T;
	options: { value: T; label: string }[];
	onChange: (value: T) => void;
};

export function Segmented<T extends string>({
	label,
	hideLabel = false,
	value,
	options,
	onChange,
}: SegmentedProps<T>) {
	return (
		<fieldset className="m-0 flex flex-col border-0 p-0">
			<legend
				className={cn(
					"mb-1 p-0 text-[length:var(--text-ui-sm)] text-[var(--color-ink-tertiary)]",
					hideLabel && "sr-only",
				)}
			>
				{label}
			</legend>
			<div className="flex items-center gap-0.5 rounded-[var(--radius-sm)] bg-[var(--color-bg-app)] p-0.5">
				{options.map((option) => {
					const active = option.value === value;
					return (
						<button
							key={option.value}
							type="button"
							aria-pressed={active}
							aria-label={`${label}: ${option.label}`}
							onClick={() => onChange(option.value)}
							className={cn(
								"min-h-6 flex-1 whitespace-nowrap rounded-[var(--radius-sm)] px-2 py-1 text-[length:var(--text-ui-sm)] transition-colors duration-[var(--motion-instant)]",
								active
									? "bg-[var(--color-accent-wash)] text-[var(--color-ink-primary)]"
									: "text-[var(--color-ink-tertiary)] hover:text-[var(--color-ink-secondary)]",
							)}
						>
							{option.label}
						</button>
					);
				})}
			</div>
		</fieldset>
	);
}
