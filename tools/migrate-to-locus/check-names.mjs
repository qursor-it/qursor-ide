// The gate step of ADR-0156 §9: fails on either earlier name in a tracked
// file's contents or path, outside this folder. The company's name stays only
// in the reverse-domain prefix (`it.qursor.`, `it/qursor/`), the GitHub
// organisation (`qursor-it`) and the publisher / copyright holder (`Qursor`, on
// a line that says so). The product called by the company's name is caught in
// review.
//
//   node tools/migrate-to-locus/check-names.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SKIP_PREFIX = 'tools/migrate-to-locus/';
const ALLOWED_PREFIXES = [/it\.qursor\./gi, /it\/qursor\//gi, /qursor-it/gi];
const UPSTREAM_REPO = /github\.com\/Nightbr\/factorai/i;

/** The rule a line breaks, or null. */
export function matchLine(line) {
	// The credit to the upstream project: its name is allowed on a line that links its repository.
	if (!UPSTREAM_REPO.test(line) && /factor[\s_-]*ai/i.test(line)) return 'factorai';
	// The earlier identifier (with -dev, -windows-smoke) is the product's, not the company's.
	if (/it[./\\]qursor[./\\]ide/i.test(line)) return 'qursor';
	let rest = line;
	for (const allowed of ALLOWED_PREFIXES) rest = rest.replace(allowed, '');
	const found = rest.match(/qursor/gi);
	if (!found) return null;
	const holder =
		/publisher|copyright/i.test(line) &&
		found.every((m) => m === 'Qursor') &&
		!/qursor[\s-]*ide/i.test(line);
	return holder ? null : 'qursor';
}

/** `{ line, rule }` for every offending line of `text`; line 0 is the path itself. */
export function findHits(path, text) {
	const hits = [];
	const pathRule = matchLine(path);
	if (pathRule) hits.push({ line: 0, rule: pathRule });
	text.split('\n').forEach((content, i) => {
		const rule = matchLine(content);
		if (rule) hits.push({ line: i + 1, rule, content: content.trim().slice(0, 120) });
	});
	return hits;
}

function main() {
	const files = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 1 << 28 })
		.toString('utf8')
		.split('\0')
		.filter((f) => f && !f.startsWith(SKIP_PREFIX));
	let count = 0;
	for (const file of files) {
		let buf;
		try {
			buf = readFileSync(file);
		} catch {
			continue; // deleted in the working tree, a submodule, a dangling link
		}
		const text = buf.includes(0) ? '' : buf.toString('utf8'); // binary: path only
		for (const { line, rule, content } of findHits(file, text)) {
			console.error(`${file}:${line}: ${rule}${content ? `: ${content}` : ''}`);
			count++;
		}
	}
	if (count > 0) {
		console.error(`check-names: ${count} hits`);
		process.exit(1);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
