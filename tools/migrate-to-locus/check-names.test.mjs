import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findHits, matchLine } from './check-names.mjs';

test('either earlier name is a hit anywhere', () => {
	assert.equal(matchLine('import x from "@factorai/ui"'), 'factorai');
	assert.equal(matchLine('FACTORAI_HOME=1'), 'factorai');
	assert.equal(matchLine('QURSOR_ENV=1'), 'qursor');
	assert.equal(matchLine('mcp__factorai__tool'), 'factorai');
	assert.equal(matchLine('pickInitials("factor ai")'), 'factorai');
	assert.equal(matchLine('Factor_AI'), 'factorai');
	assert.equal(matchLine('the qursor-core crate'), 'qursor');
	assert.equal(matchLine('Qursor IDE'), 'qursor');
});

test('the company name is allowed in its three places', () => {
	assert.equal(matchLine('identifier: "it.qursor.locus"'), null);
	assert.equal(matchLine('package it.qursor.locus.mobile'), null);
	assert.equal(matchLine('src/main/java/it/qursor/locus/Main.kt'), null);
	assert.equal(matchLine('https://github.com/qursor-it/locus'), null);
	assert.equal(matchLine('"publisher": "Qursor"'), null);
	assert.equal(matchLine('Copyright (c) 2026 Qursor'), null);
	assert.equal(matchLine('(c) copyright Qursor'), null);
});

test('the allowed forms do not excuse a product name on the same line', () => {
	assert.equal(matchLine('it.qursor.locus and qursor-core'), 'qursor');
	assert.equal(matchLine('"publisher": "Qursor", "name": "qursor-ide"'), 'qursor');
	assert.equal(matchLine('Qursor is the product'), 'qursor');
	assert.equal(matchLine('publisher QURSOR'), 'qursor');
});

test('findHits reports lines and the path', () => {
	const hits = findHits('crates/qursor-core/a.rs', 'ok\nlet x = "factorai";\nfine');
	assert.deepEqual(
		hits.map((h) => [h.line, h.rule]),
		[
			[0, 'qursor'],
			[2, 'factorai'],
		],
	);
	assert.deepEqual(findHits('crates/locus-core/a.rs', 'nothing here'), []);
});

test('the earlier identifier is a hit, with its suffixes', () => {
	assert.equal(matchLine('identifier: "it.qursor.ide"'), 'qursor');
	assert.equal(matchLine('it.qursor.ide-dev'), 'qursor');
	assert.equal(matchLine('it.qursor.ide-windows-smoke'), 'qursor');
	assert.equal(matchLine('src/main/java/it/qursor/ide/Main.kt'), 'qursor');
	assert.equal(matchLine('IT.QURSOR.IDE'), 'qursor');
});

test('a publisher or copyright line may not name the product', () => {
	assert.equal(matchLine('Copyright (c) 2026 Qursor IDE'), 'qursor');
	assert.equal(matchLine('"publisher": "Qursor-IDE"'), 'qursor');
	assert.equal(matchLine('copyright Qursor ide'), 'qursor');
});

test('the upstream credit is allowed on a line that links its repository', () => {
	assert.equal(matchLine('a fork of [factorai](https://github.com/Nightbr/factorai) by X'), null);
	assert.equal(matchLine('Upstream PRs [#5](https://github.com/Nightbr/factorai/pull/5)'), null);
	assert.equal(matchLine('It is not the official factorai project'), 'factorai');
	assert.equal(matchLine('https://github.com/Nightbr/other and factorai'), 'factorai');
	assert.equal(
		matchLine('[factorai](https://github.com/Nightbr/factorai) and qursor-core'),
		'qursor',
	);
});
