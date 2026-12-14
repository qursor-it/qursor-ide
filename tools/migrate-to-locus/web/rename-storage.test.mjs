import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MARKER_KEY, renameStorage } from './rename-storage.ts';

const memory = (initial = {}) => {
	const map = new Map(Object.entries(initial));
	return {
		map,
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => void map.set(k, String(v)),
	};
};

test('copies every earlier key to its Locus name and leaves the earlier one', () => {
	const earlier = {
		'factorai.canvas': 'a',
		'factorai.gitmode': 'b',
		'factorai.panel': 'c',
		'factorai.prTabs': 'd',
		'factorai.prefs': 'e',
		'factorai.reviewDrafts': 'f',
		'factorai.shells': 'g',
		'factorai.sidebar': 'h',
		'factorai.tabLayout': 'i',
		'factorai.terminals': 'j',
		'factorai.viewer': 'k',
		'factorai.zoom': 'l',
		'qursor.servers': 'm',
		'qursor.phoneLedger': 'n',
	};
	const s = memory(earlier);
	renameStorage(s);
	for (const [from, value] of Object.entries(earlier)) {
		const to = from.replace(/^(factorai|qursor)\./, 'locus.');
		assert.equal(s.getItem(to), value, to);
		assert.equal(s.getItem(from), value, `${from} kept`);
	}
	assert.equal(s.getItem(MARKER_KEY), '1');
});

test('never overwrites a key the new name already holds', () => {
	const s = memory({ 'factorai.zoom': 'old', 'locus.zoom': 'new' });
	renameStorage(s);
	assert.equal(s.getItem('locus.zoom'), 'new');
});

test('is idempotent: once marked, a later earlier-key is not copied', () => {
	const s = memory({ 'factorai.zoom': '1' });
	renameStorage(s);
	s.map.delete('locus.zoom');
	renameStorage(s);
	assert.equal(s.getItem('locus.zoom'), null);
});

test('an empty storage only gets the marker', () => {
	const s = memory();
	renameStorage(s);
	assert.deepEqual([...s.map.keys()], [MARKER_KEY]);
});

test('a full storage does not throw and is retried on the next load', () => {
	const s = memory({ 'factorai.zoom': '1' });
	const real = s.setItem;
	s.setItem = () => {
		throw new DOMException('full', 'QuotaExceededError');
	};
	assert.doesNotThrow(() => renameStorage(s));
	assert.equal(s.getItem('locus.zoom'), null);
	s.setItem = real;
	renameStorage(s);
	assert.equal(s.getItem('locus.zoom'), '1');
});

test('a storage that throws on access does not throw', () => {
	const s = {
		getItem: () => {
			throw new Error('blocked');
		},
		setItem: () => {
			throw new Error('blocked');
		},
	};
	assert.doesNotThrow(() => renameStorage(s));
});
