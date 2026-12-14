// migrate-to-locus: imported first by the renderer's entry point, so every
// store reads its Locus key (ADR-0156 §6).
import { renameStorage } from './rename-storage.ts';

if (typeof globalThis.localStorage !== 'undefined') renameStorage(globalThis.localStorage);
