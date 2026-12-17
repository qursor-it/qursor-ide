import { useQuery } from '@tanstack/react-query';
import { cmd } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';
import { GitBranch, Shapes } from 'lucide-react';
import type { ToolTab } from '@lib/tabGroups';
export function ToolLabel({ tab }: { tab: ToolTab }) {
	if (tab.kind === 'git')
		return (
			<>
				<GitBranch className="size-4 shrink-0" />
				<Branch dir={tab.dir} />
			</>
		);
	return (
		<>
			<Shapes className="size-4 shrink-0" />
			<Board projectId={tab.projectId} path={tab.path} />
		</>
	);
}
function Board({ projectId, path }: { projectId: string; path: string }) {
	const { data } = useQuery({
		queryKey: queryKeys.canvases(projectId),
		queryFn: () => cmd.listCanvases(projectId),
	});
	return (
		<span className="truncate">
			{path ? (data?.find((c) => c.path === path)?.title ?? path.split(/[\\/]/).pop()) : 'Canvas'}
		</span>
	);
}
function Branch({ dir }: { dir: string }) {
	const { data } = useQuery({ queryKey: queryKeys.gitRefs(dir), queryFn: () => cmd.gitRefs(dir) });
	const state = useQuery({
		queryKey: queryKeys.gitRepoState(dir),
		queryFn: () => cmd.gitRepoState(dir),
		refetchInterval: 10000,
	});
	const current = data?.local.find((b) => b.current);
	const conflicts = state.data?.conflicted.length ?? 0;
	return (
		<>
			<span className="truncate">{data?.head ?? (data?.headSha ? 'detached' : 'Git')}</span>
			{current && current.ahead > 0 && <span>↑{current.ahead}</span>}
			{current && current.behind > 0 && <span>↓{current.behind}</span>}
			{conflicts > 0 && <span className="text-destructive">{conflicts} conflicts</span>}
		</>
	);
}
