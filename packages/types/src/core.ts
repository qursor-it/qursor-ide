// The wire protocol of qursor-core, mirrored by hand from
// `qursor_core::protocol` (docs/superpowers/specs/2026-11-26-local-core-design.md §3).

import type {
	AgentRunEvent,
	AgentSessionStartEvent,
	AppError,
	ConfirmEvent,
	IdeOpenFileEvent,
	IdeStatusEvent,
	RoutineFireEvent,
	SessionAdoptedEvent,
	SessionWorktreeEvent,
	TerminalExitEvent,
	TerminalStatusEvent,
} from './index';

/** Binary frame opcodes: 1 output (core to client), 2 input, 3 resize, and
 *  4 snapshot begin, 5 snapshot data, 6 snapshot end (core to client). */
export type Op = 1 | 2 | 3 | 4 | 5 | 6;

export type ClientType = 'app' | 'renderer' | 'cli';

/** Where the local core listens, from the app's `core_endpoint` command. The
 *  secret never goes to storage or a log (design §3). */
export interface CoreEndpoint {
	url: string;
	secret: string;
	hostId: string;
}

export type ClientMsg =
	| {
			type: 'hello';
			secret: string;
			clientId: string;
			clientType: ClientType;
			protocolVersion: number;
			appVersion: string;
			capabilities: string[];
	  }
	| { type: 'ping' }
	| { type: 'request'; requestId: number; method: string; params: unknown };

/** Terminal bytes never travel as an event: they are binary `Output` frames. */
export type CoreEvent =
	| { event: 'terminalStatus'; payload: TerminalStatusEvent }
	| { event: 'terminalExit'; payload: TerminalExitEvent }
	| { event: 'sessionAdopted'; payload: SessionAdoptedEvent }
	| { event: 'sessionWorktree'; payload: SessionWorktreeEvent }
	| { event: 'agentSessionStart'; payload: AgentSessionStartEvent }
	| { event: 'delegationsChanged'; payload: { projectId: string } }
	| { event: 'ideOpenFile'; payload: IdeOpenFileEvent }
	| { event: 'ideStatus'; payload: IdeStatusEvent }
	| { event: 'agentTerminalRun'; payload: AgentRunEvent }
	| { event: 'agentTerminalConfirm'; payload: ConfirmEvent }
	| { event: 'routinesChanged'; payload: { projectId: string } }
	| { event: 'routineFire'; payload: RoutineFireEvent }
	| { event: 'attention'; payload: AttentionNotice }
	| { event: 'phonePairRequest'; payload: PhonePairRequest }
	| { event: 'phonePaired'; payload: PhonePaired }
	| { event: 'phoneTyping'; payload: PhoneTyping }
	| { event: 'leaseEnded'; payload: Record<string, never> };

/** A phone typed into a terminal (ADR-0145): at most every 2 s per phone and
 *  terminal, so "typing on {device}" clears 5 s after the last one. */
export interface PhoneTyping {
	deviceId: string;
	deviceName: string;
	terminalId: string;
}

/** What `lease.open` answers (ADR-0145): how long the lease lasts without
 *  typing, and at the most, in ms from the answer, so no clock is compared. */
export interface PhoneLease {
	idleMs: number;
	capMs: number;
}

/** A phone paired to a host, told to every app connected (ADR-0142). */
export interface PhonePaired {
	device: PhoneDevice;
	allowedBy: string;
	at: number;
}

/** A phone paired to a host (F52). Keys never leave the host. */
export interface PhoneDevice {
	id: string;
	name: string;
	role: 'owner' | 'teammate';
	scopes: PhoneScope[];
	fingerprint: string;
	pairedAt: number;
	lastUsedAt: number;
	revokedAt: number | null;
	revokedReason: string | null;
}

export type PhoneScope = 'read' | 'answer' | 'input' | 'lifecycle' | 'device-self';

/** An address a host's phone listener may bind (F52). */
export interface PhoneBindCandidate {
	ip: string;
	iface: string;
}

/** `phone.status`: whether a host serves phones, and where (F52). */
export interface PhoneStatus {
	available: boolean;
	listening: boolean;
	bind?: string | null;
	port?: number | null;
	hostKeyFingerprint?: string;
	cap?: PhoneScope[];
	candidates?: PhoneBindCandidate[];
}

/** `phone.offer`: a pairing code, valid once, until `expiresAt` (seconds). */
export interface PhoneOffer {
	offerId: string;
	url: string;
	expiresAt: number;
}

/** One phone call, as audited: never its params (ADR-0139 §7). */
export interface PhoneAuditRow {
	id: number;
	at: number;
	deviceId: string;
	method: string;
	result: string;
}

/** A phone scanned a pairing code and waits for Allow (F52). */
export interface PhonePairRequest {
	offerId: string;
	deviceName: string;
	fingerprint: string;
}

/** A session wants you and no client window is focused (F32); the app shows it. */
export interface AttentionNotice {
	sessionId: string | null;
	terminalId: string;
	title: string;
	body: string;
}

export type ServerMsg =
	| {
			type: 'server_info';
			hostId: string;
			version: string;
			protocolVersion: number;
			features: string[];
	  }
	/** A phone's session is signed in (F52): its handshake, in place of
	 *  `server_info`. */
	| { type: 'ready'; hostId: string; version: string; device: PhoneDevice }
	| { type: 'pong' }
	| { type: 'response'; requestId: number; result: unknown }
	| { type: 'rpc_error'; requestId: number; error: AppError }
	| ({ type: 'event' } & CoreEvent);
