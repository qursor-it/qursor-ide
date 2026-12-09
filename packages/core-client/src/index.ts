// The client of a qursor-core socket, shared by the desktop renderer and the
// Locus phone app (F52): JSON for control, binary frames for terminal bytes.
export {
	connectCore,
	type ConnectOptions,
	type CoreClient,
	type CoreSocket,
	type CoreStatus,
	type Payload,
	type SocketEvents,
} from './client';
export { decodeFrame, encodeFrame, encodeResize, Op } from './frames';
export { formatError, isAppError } from './errors';
