import { BrandIcon } from '@components/brand/Brand';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@locus/ui';
import { useAddProject } from '@hooks/useAddProject';
import { useInstalledAgents } from '@hooks/useInstalledAgents';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { useAddProjectStore } from '@store/addProjectStore';
import { ChevronDown, FolderPlus, History } from 'lucide-react';
import { ImportMenuItems } from './ImportMenuItems';

export function FirstRunHero() {
	const addProject = useAddProject();
	const adding = useAddProjectStore((s) => s.adding);
	const error = useAddProjectStore((s) => s.error);
	const installed = useInstalledAgents();
	const settings = useSettingsModal();

	return (
		// Two spacers, 2 : 3, rather than `justify-center`: the geometric middle
		// of a pane reads low, and the optical centre sits a little above it.
		<main
			className="flex h-full flex-col items-center overflow-y-auto p-6 text-center"
			data-testid="first-run"
		>
			<div aria-hidden className="flex-[2]" />
			<BrandIcon />
			<h2 className="mt-4 font-bold text-2xl tracking-tight">Welcome to Locus</h2>
			<p className="mt-2 max-w-md text-muted-foreground text-sm">
				Add a project folder or import your previous sessions.
			</p>
			<div className="mt-6 flex flex-wrap justify-center gap-2">
				<Button
					size="lg"
					data-testid="empty-add-project"
					disabled={adding}
					onClick={() => void addProject()}
				>
					<FolderPlus aria-hidden /> Add a folder
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="lg" data-testid="empty-open-import">
							<History aria-hidden /> Import history{' '}
							<ChevronDown aria-hidden className="text-muted-foreground" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start" className="w-56">
						<ImportMenuItems label={(name) => name} />
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{error && (
				<p role="alert" className="mt-4 text-destructive text-xs" data-testid="add-project-error">
					{error}
				</p>
			)}
			{/* Adding still works — a folder is a folder — but nothing could be
			    started in it, and this is where that is cheapest to learn (F1). */}
			{installed.length === 0 && (
				<p className="mt-4 max-w-md text-muted-foreground text-xs" data-testid="first-run-no-agent">
					No agent found. Install Claude Code or Codex, or set its path in{' '}
					<Button
						variant="link"
						className="h-auto p-0 text-xs"
						onClick={() => settings.open('agents')}
					>
						Settings → Agents
					</Button>
					.
				</p>
			)}
			<div aria-hidden className="flex-[3]" />
		</main>
	);
}
