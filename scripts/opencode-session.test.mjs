import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { QursorSession } from '../crates/qursor-core/src/agents/opencode-session.mjs';
import OpenCodeV2 from '../crates/qursor-core/src/agents/opencode-session-v2.mjs';

function paths() {
	const dir = mkdtempSync(join(tmpdir(), 'qursor-opencode-'));
	return { id: join(dir, 'id'), status: join(dir, 'status') };
}

function setEnv(signal, session) {
	process.env.QURSOR_OPENCODE_SESSION_SIGNAL = signal.id;
	process.env.QURSOR_OPENCODE_STATUS_SIGNAL = signal.status;
	if (session) process.env.QURSOR_OPENCODE_STATUS_SESSION = session;
	else delete process.env.QURSOR_OPENCODE_STATUS_SESSION;
}

function clearEnv() {
	delete process.env.QURSOR_OPENCODE_SESSION_SIGNAL;
	delete process.env.QURSOR_OPENCODE_STATUS_SIGNAL;
	delete process.env.QURSOR_OPENCODE_STATUS_SESSION;
}

function read(path) {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return null;
	}
}

async function waitFor(path, expected) {
	for (let i = 0; i < 100; i += 1) {
		if (read(path) === expected) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.equal(read(path), expected, `${path} never became ${expected}`);
}

test('the 1.x adapter reports the first root session and its state', async () => {
	const signal = paths();
	setEnv(signal);
	try {
		const hooks = await QursorSession();
		const fire = (type, properties = {}) => hooks.event({ event: { type, properties } });

		await fire('session.created', { info: { id: 'ses_child', parentID: 'ses_root' } });
		assert.equal(read(signal.id), null, 'a child session is not the terminal');

		await fire('session.created', { info: { id: 'ses_root' } });
		assert.equal(read(signal.id), 'ses_root');

		await fire('session.status', { sessionID: 'ses_other', status: { type: 'idle' } });
		assert.equal(read(signal.status), null, 'another session does not move this dot');

		await fire('session.status', { sessionID: 'ses_root', status: { type: 'busy' } });
		assert.equal(read(signal.status), 'working');
		await fire('session.status', { sessionID: 'ses_root', status: { type: 'idle' } });
		assert.equal(read(signal.status), 'waiting_input');
	} finally {
		clearEnv();
	}
});

test('the 1.x adapter follows a resumed session from its env id', async () => {
	const signal = paths();
	setEnv(signal, 'ses_resumed');
	try {
		const hooks = await QursorSession();
		await hooks.event({
			event: {
				type: 'session.status',
				properties: { sessionID: 'ses_resumed', status: { type: 'busy' } },
			},
		});
		assert.equal(read(signal.status), 'working');
		assert.equal(read(signal.id), null, 'a resume has no id to adopt');
	} finally {
		clearEnv();
	}
});

test('the 2.x adapter follows execution events', async () => {
	const signal = paths();
	setEnv(signal);
	const events = [
		{ type: 'session.created', data: { sessionID: 'ses_child', parentID: 'ses_root' } },
		{ type: 'session.created', data: { sessionID: 'ses_root' } },
		{ type: 'session.execution.started', data: { sessionID: 'ses_root' } },
		{ type: 'session.execution.succeeded', data: { sessionID: 'ses_root' } },
	];
	let cleanup;
	try {
		cleanup = await OpenCodeV2.setup({
			event: {
				subscribe: async function* () {
					for (const event of events) yield event;
				},
			},
		});
		await waitFor(signal.status, 'waiting_input');
		assert.equal(read(signal.id), 'ses_root');
	} finally {
		cleanup?.();
		clearEnv();
	}
});
