import { useGitModeStore } from '@store/gitModeStore';
import { useCanvasStore } from '@store/canvasStore';
import { useFolderChats } from '@store/chatLaunch';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { Project } from '@locus/types';
import { cmd } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';

interface ActiveProject {
	/** Project id from the route, if the current route has one. */
	projectId: string | undefined;
	project: Project | undefined;
	/** Absolute project directory, or null when unresolved / off-disk. */
	root: string | null;
	/** True while the projects list is still loading — distinguishes "no root
	 *  yet" from "this project has no root". */
	isLoading: boolean;
}

/**
 * The project the current route is about. `/projects/$id` names it `id`,
 * `/projects/$projectId/sessions/$sessionId` names it `projectId`; routes like
 * `/search` name neither, and get `undefined`.
 */
export function useActiveProject(override?: string): ActiveProject {
	const params = useParams({ strict: false }) as { id?: string; projectId?: string };
	const projectId = override ?? params.id ?? params.projectId;

	const projectsQ = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	});

	const folder = useFolderChats((s) => s.folders.find((f) => f.id === projectId));
	const project = folder ?? projectsQ.data?.find((p) => p.id === projectId);

	return {
		projectId,
		project,
		root: project?.realPath ?? null,
		isLoading: projectsQ.isLoading,
	};
}

export function useWorkspaceProject(): ActiveProject {
	const mode = useGitModeStore((s) => s.mode);
	const gitId = useGitModeStore((s) => s.tabs.find((t) => t.dir === s.activeDir)?.projectId);
	const canvasId = useCanvasStore((s) => s.selected?.projectId ?? s.library);
	const projectId = mode === 'git' ? gitId : mode === 'canvas' ? canvasId : undefined;
	return useActiveProject(projectId);
}
