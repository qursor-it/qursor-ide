// F54 in specs/05-features.md. The renderer must recover even if the CLI never settles.
export class TurnInterrupted extends Error {}
export function turnGuard(cancel: () => void) {
	let interrupt!: (reason: Error) => void;
	const interrupted = new Promise<never>((_, reject) => {
		interrupt = reject;
	});
	let idle: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	const deadline = setTimeout(() => stop('Turn timed out after 10 minutes.'), 600_000);
	function dispose() {
		closed = true;
		clearTimeout(idle);
		clearTimeout(deadline);
	}
	function stop(reason = 'Turn stopped.') {
		if (closed) return;
		dispose();
		interrupt(new TurnInterrupted(reason));
		cancel();
	}
	function activity(approval = false) {
		if (closed) return;
		clearTimeout(idle);
		if (!approval)
			idle = setTimeout(() => stop('No response for 90 seconds. Turn stopped.'), 90_000);
	}
	activity();
	return {
		interrupted,
		stop,
		activity,
		dispose,
		get closed() {
			return closed;
		},
	};
}
