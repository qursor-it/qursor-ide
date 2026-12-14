import { cn } from '@locus/ui';
import { useMotion } from '@lib/motion';
import { useEffect, useId, useRef } from 'react';
import {
	DROP_DOT,
	DROP_DOT_CX,
	DROP_DOT_CY,
	DROP_KEYFRAMES,
	DROP_STILL,
	type MarkAnimate,
	markRepeatCount,
} from './locusMark';

const SPLINE = {
	calcMode: 'spline',
	keyTimes: '0;.33;.66;1',
	keySplines: '.45 0 .55 1;.45 0 .55 1;.45 0 .55 1',
	dur: '7s',
} as const;

/**
 * The drop as inline SVG, so it can move (specs/09-branding.md B6, ADR-0160).
 *
 * Animated with SMIL, which costs no JS timers. Under reduced motion no
 * `<animate>` is rendered at all, because SMIL ignores the stylesheet. A loop
 * pauses while the window is hidden or unfocused. Decorative, like `BrandMark`.
 */
export function LocusMark({
	size = 18,
	className,
	animate,
}: {
	size?: number;
	className?: string;
	animate: MarkAnimate;
}) {
	const gradient = useId();
	const ref = useRef<SVGSVGElement>(null);
	const repeatCount = markRepeatCount(animate, useMotion());

	useEffect(() => {
		const svg = ref.current;
		if (animate !== 'loop' || !repeatCount || !svg) return;
		const pause = () => svg.pauseAnimations();
		const resume = () => svg.unpauseAnimations();
		const onVisibility = () => (document.hidden ? pause() : resume());
		// Mounted while the window is already in the background: no event will say so.
		if (document.hidden || !document.hasFocus()) pause();
		document.addEventListener('visibilitychange', onVisibility);
		window.addEventListener('blur', pause);
		window.addEventListener('focus', resume);
		return () => {
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('blur', pause);
			window.removeEventListener('focus', resume);
		};
	}, [animate, repeatCount]);

	return (
		<svg
			// A new timeline whenever motion turns on: `<animate>` added to a running
			// one would join it mid-cycle, or after a single run has already ended.
			key={repeatCount ?? 'still'}
			ref={ref}
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 64 64"
			width={size}
			height={size}
			aria-hidden="true"
			data-testid="locus-mark"
			className={cn('shrink-0', className)}
		>
			<defs>
				<linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
					<stop offset="0" stopColor="#7193C8" />
					<stop offset="1" stopColor="#694F9C" />
				</linearGradient>
			</defs>
			<path d={DROP_STILL} fill={`url(#${gradient})`}>
				{repeatCount && (
					<animate
						attributeName="d"
						values={DROP_KEYFRAMES.join(';')}
						repeatCount={repeatCount}
						{...SPLINE}
					/>
				)}
			</path>
			<circle {...DROP_DOT} fill="#FFFFFF">
				{repeatCount && (
					<>
						<animate
							attributeName="cx"
							values={DROP_DOT_CX}
							repeatCount={repeatCount}
							{...SPLINE}
						/>
						<animate
							attributeName="cy"
							values={DROP_DOT_CY}
							repeatCount={repeatCount}
							{...SPLINE}
						/>
					</>
				)}
			</circle>
		</svg>
	);
}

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
 * The app icon, for About (F29): the same gradient mark, larger, and looping. Kept as its own
 * export so callers need not care that the one-colour cut no longer exists.
 */
export function BrandIcon({ className }: { className?: string }) {
	return <LocusMark size={64} animate="loop" className={className} />;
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
