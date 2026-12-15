import type { Project } from '@locus/types';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export const useChatLaunch = create<{
	target: Project | null | undefined;
	show: (target?: Project) => void;
	hide: () => void;
}>()((set) => ({
	target: undefined,
	show: (target) => set({ target: target ?? null }),
	hide: () => set({ target: undefined }),
}));
// F1: private to this window, including a renderer refresh. Never a member of list_projects.
export const useFolderChats = create<{ folders: Project[]; remember: (p: Project) => void }>()(
	persist(
		(set) => ({
			folders: [],
			remember: (p) =>
				set((s) => (s.folders.some((f) => f.id === p.id) ? s : { folders: [...s.folders, p] })),
		}),
		{ name: 'locus.folderChats', storage: createJSONStorage(() => sessionStorage) },
	),
);
export function folderChat(path: string): Project {
	return {
		id: `folder-${crypto.randomUUID()}`,
		displayName: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
		realPath: path,
		missing: false,
		windowsFilesystem: false,
		sessionCount: 0,
		lastSessionAt: null,
		profileId: null,
		profileName: null,
	};
}
