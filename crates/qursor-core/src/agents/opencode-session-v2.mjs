import { writeFileSync } from 'node:fs';

// OpenCode 2.x. Same signal contract as the 1.x adapter (ADR-0129), but the
// 2.x plugin API is a default export with `setup(ctx)`, and events arrive on
// `ctx.event.subscribe()` under `event.data`.
export default {
	id: 'qursor-session',
	async setup(ctx) {
		const idPath = process.env.QURSOR_OPENCODE_SESSION_SIGNAL;
		const statusPath = process.env.QURSOR_OPENCODE_STATUS_SIGNAL;
		let sessionId = process.env.QURSOR_OPENCODE_STATUS_SESSION || null;

		const writeStatus = (status) => {
			if (!statusPath || !sessionId) return;
			try {
				writeFileSync(statusPath, status);
			} catch {
				// The status is a hint; never let a failed write break the session.
			}
		};

		const sessionOf = (data) =>
			data?.sessionID ?? data?.info?.id ?? data?.session?.id ?? data?.session?.sessionID;

		const adopt = (data) => {
			const id = sessionOf(data);
			if (!id || sessionId) return;
			if (data?.parentID || data?.info?.parentID || data?.session?.parentID) return;
			sessionId = id;
			if (!idPath) return;
			try {
				writeFileSync(idPath, id, { flag: 'wx' });
			} catch {
				// A prior root session may already have claimed this terminal.
			}
		};

		const controller = new AbortController();
		void (async () => {
			try {
				for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
					const data = event.data ?? {};
					switch (event.type) {
						case 'session.created':
							adopt(data);
							break;
						case 'session.execution.started':
							if (sessionOf(data) === sessionId) writeStatus('working');
							break;
						case 'session.execution.succeeded':
						case 'session.execution.failed':
						case 'session.execution.interrupted':
						case 'session.idle':
						case 'session.error':
						case 'permission.asked':
							if (sessionOf(data) === sessionId) writeStatus('waiting_input');
							break;
						case 'permission.replied':
							if (sessionOf(data) === sessionId) writeStatus('working');
							break;
						case 'session.status': {
							const type = data.status?.type;
							if (sessionOf(data) !== sessionId) break;
							if (type === 'idle') writeStatus('waiting_input');
							else if (type === 'busy' || type === 'retry') writeStatus('working');
							break;
						}
					}
				}
			} catch {
				// The stream ends when the session does; setup must not reject.
			}
		})();

		return () => controller.abort();
	},
};
