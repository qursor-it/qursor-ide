// Build the migrator the Windows installer carries (installer.nsh includes
// `dist/migrate-to-locus.exe` with `File`, so it must exist before makensis runs).
//
// `node tools/migrate-to-locus/build.mjs`: a release build copied to `dist/`.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');

execFileSync('cargo', ['build', '--release', '-p', 'migrate-to-locus'], {
	cwd: ROOT,
	stdio: 'inherit',
});
const dist = resolve(HERE, 'dist');
mkdirSync(dist, { recursive: true });
copyFileSync(
	// Where cargo put it: `CARGO_TARGET_DIR` moves the whole target folder.
	resolve(ROOT, process.env.CARGO_TARGET_DIR ?? 'target', 'release', 'migrate-to-locus.exe'),
	resolve(dist, 'migrate-to-locus.exe'),
);
