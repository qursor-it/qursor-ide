import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { windowsConfigProblems } from './windows-native.mjs';

const windowsConfig = JSON.parse(
	await readFile(
		new URL('../apps/desktop/src-tauri/tauri.windows.conf.json', import.meta.url),
		'utf8',
	),
);
// The real key is pasted by the owner; fixtures use a synthetic one.
windowsConfig.plugins.updater.pubkey = 'synthetic-pubkey';
const appConfig = JSON.parse(
	await readFile(new URL('../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
);

test('Windows native configuration creates only an NSIS bundle without updater artifacts', () => {
	assert.deepEqual(windowsConfigProblems(windowsConfig, appConfig), []);
});

test('native product metadata is branded', () => {
	assert.equal(appConfig.productName, 'Locus');
	assert.equal(appConfig.identifier, 'it.qursor.locus');
	assert.ok(appConfig.app.windows.some((window) => window.title === 'Locus'));

	const renamed = structuredClone(appConfig);
	renamed.productName = 'other';
	renamed.identifier = 'dev.other';
	renamed.app.windows[0].title = 'other';
	assert.deepEqual(windowsConfigProblems(windowsConfig, renamed), [
		'Tauri productName must be "Locus"',
		'Tauri identifier must be "it.qursor.locus"',
		'Tauri window title must be "Locus"',
	]);
});

test('Windows overlay cannot replace the product name or stable release identity', () => {
	const config = structuredClone(windowsConfig);
	config.productName = 'other';
	config.identifier = 'dev.other';
	assert.deepEqual(windowsConfigProblems(config, appConfig), [
		'Windows productName override must be "Locus"',
		'Windows identifier override must be "it.qursor.locus"',
	]);
});

test('Windows native configuration fails closed if the updater feed or key is wrong', () => {
	const config = structuredClone(windowsConfig);
	config.plugins.updater.endpoints = ['https://example.invalid/latest.json'];
	config.plugins.updater.pubkey = 'REPLACE_WITH_QURSOR_UPDATER_PUBKEY';

	assert.deepEqual(windowsConfigProblems(config, appConfig), [
		'plugins.updater.endpoints must be exactly [https://github.com/qursor-it/locus/releases/latest/download/latest.json]',
		'plugins.updater.pubkey must be the updater public key',
	]);
	config.plugins.updater.pubkey = '';
	assert.equal(windowsConfigProblems(config, appConfig).length, 2);
});

test('source builds keep an empty updater feed in the base configuration', () => {
	const app = structuredClone(appConfig);
	app.plugins.updater.endpoints = ['https://example.invalid/latest.json'];
	assert.deepEqual(windowsConfigProblems(windowsConfig, app), [
		'tauri.conf.json plugins.updater.endpoints must be an empty array',
	]);
});

test('Windows native configuration fails closed if a non-NSIS target or updater artifacts are enabled', () => {
	const config = structuredClone(windowsConfig);
	config.bundle.targets = ['nsis', 'msi'];
	config.bundle.createUpdaterArtifacts = true;

	assert.deepEqual(windowsConfigProblems(config, appConfig), [
		'bundle.targets must contain only "nsis"',
		'bundle.createUpdaterArtifacts must be false',
	]);
});

test('Windows installer keeps the hook that runs the migration', () => {
	const config = structuredClone(windowsConfig);
	delete config.bundle.windows;
	assert.deepEqual(windowsConfigProblems(config, appConfig), [
		'bundle.windows.nsis.installerHooks must be "./windows/hooks.nsh"',
	]);
});
