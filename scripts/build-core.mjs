// Build the locus-core binary the app starts
// (docs/superpowers/specs/2026-11-26-local-core-design.md §1).
//
// `node scripts/build-core.mjs`: a debug build in `target/debug`, beside the
// app `tauri dev` runs, which is where the app looks for it.
// `node scripts/build-core.mjs --bundle`: a release build copied to
// `apps/desktop/src-tauri/binaries/locus-core-<target triple>[.exe]`, the name
// Tauri's `bundle.externalBin` wants; the bundler puts it beside the app.
// On Windows that build carries the tray (`--features tray`, design §2).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cargo = (args) => execFileSync('cargo', args, { cwd: ROOT, stdio: 'inherit' });

if (!process.argv.includes('--bundle')) {
	cargo(['build', '-p', 'locus-core', '--bin', 'locus-core']);
} else {
	// Set by the Tauri CLI for its before-commands; the host otherwise.
	const triple =
		process.env.TAURI_ENV_TARGET_TRIPLE ??
		/^host: (.+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1];
	const windows = triple.includes('windows');
	// The core's tray (design §2) is Windows-only for now.
	const features = windows ? ['--features', 'tray'] : [];
	cargo([
		'build',
		'--release',
		'-p',
		'locus-core',
		'--bin',
		'locus-core',
		'--target',
		triple,
		...features,
	]);
	const exe = windows ? '.exe' : '';
	const out = resolve(ROOT, 'apps/desktop/src-tauri/binaries');
	mkdirSync(out, { recursive: true });
	copyFileSync(
		// Where cargo put it: `CARGO_TARGET_DIR` moves the whole target folder.
		resolve(ROOT, process.env.CARGO_TARGET_DIR ?? 'target', triple, 'release', `locus-core${exe}`),
		resolve(out, `locus-core-${triple}${exe}`),
	);
	// migrate-to-locus: the Windows installer carries the migrator (ADR-0156 §4).
	if (windows)
		execFileSync('node', [resolve(ROOT, 'tools/migrate-to-locus/build.mjs')], { stdio: 'inherit' });
}
