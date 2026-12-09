/** What the phone types into a terminal (F52): Send's bytes and the key row's
 *  escape sequences, as a VT220-style terminal sends them. */

/** The most one Send may carry; the host drops a larger frame (ADR-0145). */
export const MAX_SEND = 64 * 1024;

const ESC = '\x1b';

/** The key row, in order. */
export const KEYS: readonly { label: string; seq: string }[] = [
	{ label: 'Esc', seq: ESC },
	{ label: 'Tab', seq: '\t' },
	{ label: 'Shift-Tab', seq: `${ESC}[Z` },
	{ label: '^C', seq: '\x03' },
	{ label: '^D', seq: '\x04' },
	{ label: '←', seq: `${ESC}[D` },
	{ label: '↑', seq: `${ESC}[A` },
	{ label: '↓', seq: `${ESC}[B` },
	{ label: '→', seq: `${ESC}[C` },
	{ label: 'Home', seq: `${ESC}[H` },
	{ label: 'End', seq: `${ESC}[F` },
	{ label: 'PgUp', seq: `${ESC}[5~` },
	{ label: 'PgDn', seq: `${ESC}[6~` },
	...['P', 'Q', 'R', 'S'].map((c, i) => ({ label: `F${i + 1}`, seq: `${ESC}O${c}` })),
	...[15, 17, 18, 19, 20, 21, 23, 24].map((n, i) => ({ label: `F${i + 5}`, seq: `${ESC}[${n}~` })),
];

/** Send: the text as a paste, then Enter. A program that asked for bracketed
 *  paste gets the markers, so it takes several lines as one input; otherwise
 *  each newline is a Return. */
export function sendBytes(text: string, bracketed: boolean): string {
	const body = text.replace(/\r?\n/g, '\r');
	return bracketed ? `${ESC}[200~${body}${ESC}[201~\r` : `${body}\r`;
}

/** Lines a Send would run one by one: more than one asks first. */
export function linesToRun(text: string, bracketed: boolean): number {
	return bracketed ? 1 : text.split(/\r?\n/).length;
}

/** A live keystroke under the sticky Ctrl and Alt: Ctrl turns a letter into its
 *  control character, Alt puts Escape before it. */
export function modified(data: string, ctrl: boolean, alt: boolean): string {
	let out = data;
	if (ctrl && out.length === 1) {
		const c = out.toUpperCase().charCodeAt(0);
		if (c >= 0x40 && c <= 0x5f) out = String.fromCharCode(c & 0x1f);
		else if (out === ' ') out = '\0';
	}
	return alt ? ESC + out : out;
}
