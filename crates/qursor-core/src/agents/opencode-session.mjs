import { writeFileSync } from 'node:fs';

// OpenCode 1.x. ADR-0122: report the first root session of this process.
// ADR-0129: report that session's state beside the id, for the status dot.
export const QursorSession = async () => {
	const idPath = process.env.QURSOR_OPENCODE_SESSION_SIGNAL;
	const statusPath = process.env.QURSOR_OPENCODE_STATUS_SIGNAL;
	// A resume already knows the id; a new session learns it on creation.
	let sessionId = process.env.QURSOR_OPENCODE_STATUS_SESSION || null;

	const writeStatus = (status) => {
		if (!statusPath || !sessionId) return;
		try {
			writeFileSync(statusPath, status);
		} catch {
			// The status is a hint; never let a failed write break the session.
		}
	};

	return {
		event: async ({ event }) => {
			const properties = event.properties ?? {};
			if (event.type === 'session.created') {
				const info = properties.info;
				if (!info?.id || info.parentID || sessionId) return;
				sessionId = info.id;
				if (!idPath) return;
				try {
					writeFileSync(idPath, info.id, { flag: 'wx' });
				} catch {
					// A prior root session may already have claimed this terminal.
				}
				return;
			}

			if (!sessionId) return;
			const session =
				properties.sessionID ??
				properties.info?.id ??
				properties.permission?.sessionID ??
				properties.session?.id;
			if (session !== sessionId) return;

			switch (event.type) {
				case 'session.status': {
					const type = properties.status?.type;
					if (type === 'idle') writeStatus('waiting_input');
					else if (type === 'busy' || type === 'retry') writeStatus('working');
					break;
				}
				case 'session.idle':
				case 'session.error':
				case 'permission.updated':
				case 'permission.asked':
					writeStatus('waiting_input');
					break;
				case 'permission.replied':
					writeStatus('working');
					break;
			}
		},
	};
};
