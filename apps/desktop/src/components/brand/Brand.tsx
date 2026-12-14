import { cn } from '@locus/ui';

/**
 * The Locus mark, the drop (specs/09-branding.md B1, ADR-0159): a blob in the
 * brand's blue-to-violet gradient with a white dot. Served from
 * `public/locus-mark.svg`, a copy of the master, so it is full-colour only — it
 * does not take `currentColor`.
 *
 * Decorative by default: the wordmark beside it already says "Locus".
 */
function BrandMark({ className }: { className?: string }) {
	return (
		<img
			src="/locus-mark.svg"
			alt=""
			aria-hidden="true"
			draggable={false}
			className={cn('size-4.5 object-contain', className)}
		/>
	);
}

/**
 * The wordmark: "Locus", one text node.
 */
export function BrandWordmark({ className }: { className?: string }) {
	return <span className={cn('font-bold text-sm tracking-tight', className)}>Locus</span>;
}

/**
 * The app icon, for About (F29): the same gradient mark, larger. Kept as its own
 * export so callers need not care that the one-colour cut no longer exists.
 */
export function BrandIcon({ className }: { className?: string }) {
	return (
		<img
			src="/locus-mark.svg"
			alt=""
			aria-hidden="true"
			draggable={false}
			className={cn('size-16 object-contain', className)}
		/>
	);
}

/** Mark plus wordmark, the lockup used in the header. */
export function Brand({ className }: { className?: string }) {
	return (
		<span className={cn('flex items-center gap-2', className)}>
			<BrandMark />
			<BrandWordmark />
		</span>
	);
}
