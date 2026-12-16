/** `9:05`, or `9:05 AM` — whichever clock the app is set to (`prefsStore`'s
 *  `clock24`).
 *
 *  Passed in rather than read from the store here, so this file stays a pure
 *  module its tests can drive without a store — the same rule `lib/` follows
 *  for `sessionGroups`. */
export function formatClock(hour: number, minute: number, clock24 = true): string {
	const mm = String(minute).padStart(2, '0');
	if (clock24) return `${hour}:${mm}`;
	const suffix = hour < 12 ? 'AM' : 'PM';
	const h12 = hour % 12 === 0 ? 12 : hour % 12;
	return `${h12}:${mm} ${suffix}`;
}

export function formatStamp(when: Date, clock24: boolean): string {
	const date = `${String(when.getDate()).padStart(2, '0')}/${String(when.getMonth() + 1).padStart(2, '0')}`;
	return `${date} ${formatClock(when.getHours(), when.getMinutes(), clock24)}`;
}

/**
 * What a routine's session is called before Claude has written a transcript to
 * take a title from: the routine, and **when this run started**.
 *
 * The time is the point (2026-08-29, user request). A daily routine produces a
 * row a day with the same name, and until the transcript exists there is
 * nothing else to tell two of them apart — least of all in the sidebar, where
 * several can be live at once.
 *
 * Here rather than beside the two lists that draw it, so neither has to import
 * the other's route module: doing that once pulled a whole route — and its
 * `unplugin-icons` virtual imports — into a store test's module graph.
 */
export function routineSessionLabel(
	origin: { routineName: string; startedAt: number },
	clock24: boolean,
): string {
	return `${origin.routineName} · ${formatStamp(new Date(origin.startedAt), clock24)}`;
}
