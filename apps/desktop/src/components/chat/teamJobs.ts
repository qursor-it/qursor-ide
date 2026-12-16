import type { Brief } from '@lib/routing';
import type { ChatSelection, ChatMode } from '@locus/types';
import type { ChatDelegate } from './delegates';
export type TeamJob = {
	text: string;
	selection: ChatSelection;
	mode: ChatMode;
	checkoutPath?: string;
};
export function parseTeam(text: string) {
	const items: Brief[] = [];
	for (const line of text.trim().split(/\r?\n/)) {
		const match = /^@(claude|codex|opencode|antigravity)(?:\(([^)]*)\))?\s+(.+)/i.exec(line.trim());
		if (match)
			items.push({
				provider: match[1].toLowerCase() as Brief['provider'],
				...(match[2] ? { hint: match[2] } : {}),
				text: match[3].trim(),
			});
		else if (items.length)
			items[items.length - 1].text = `${items[items.length - 1].text}\n${line}`;
		else return [];
	}
	return items;
}
export function readyJobs(threads: ChatDelegate[], limit: number, root: string) {
	const active = threads.filter((t) => t.busy);
	let remaining = limit - active.length;
	const occupied = new Set(
		active.filter((t) => t.initialMode !== 'plan').map((t) => t.checkoutPath ?? root),
	);
	const ready = new Set<string>();
	for (const t of threads) {
		if (remaining <= 0) break;
		if (!t.scheduled || t.busy) continue;
		if (t.initialMode !== 'plan') {
			const path = t.checkoutPath ?? root;
			if (occupied.has(path)) continue;
			occupied.add(path);
		}
		ready.add(t.id);
		remaining--;
	}
	return ready;
}
