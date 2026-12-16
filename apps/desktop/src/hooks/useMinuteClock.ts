import { useEffect, useState } from 'react';
/** Re-render once a minute: staleness and a window's reset are both about the
 *  clock, and no event arrives when only time has passed. */
export function useMinuteClock(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), 60_000);
		return () => window.clearInterval(id);
	}, []);
	return now;
}
