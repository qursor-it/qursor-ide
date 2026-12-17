import { ProjectIcon } from '@components/layout/ProjectIcon';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Button,
	Input,
} from '@locus/ui';
import { queryKeys } from '@lib/queryKeys';
import { cmd, pickFolder } from '@lib/tauri';
import { looseRepoId, useGitModeStore } from '@store/gitModeStore';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';

export function GitOpenMenu() {
	const openTab = useGitModeStore((s) => s.openTab);
	const { data: projects = [] } = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	});
	const [filter, setFilter] = useState('');
	const [menuOpen, setMenuOpen] = useState(false);
	const needle = filter.trim().toLowerCase();
	const shown = projects.filter(
		(p) =>
			!needle ||
			p.displayName.toLowerCase().includes(needle) ||
			p.realPath.toLowerCase().includes(needle),
	);
	return (
		<DropdownMenu
			open={menuOpen}
			onOpenChange={(open) => {
				setMenuOpen(open);
				if (!open) setFilter('');
			}}
		>
			<DropdownMenuTrigger asChild>
				{/* Labelled, not a bare +: this is how another project's history is
					    opened, and a glyph alone did not say so (ADR-0100). */}
				<Button
					variant="default"
					size="default"
					aria-label="Open Git tab"
					title="Open another project's repository"
					data-testid="git-open-tab"
					className="w-full"
				>
					<Plus /> Open repository
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					data-testid="git-open-repository"
					onSelect={() =>
						void pickFolder('Open repository').then((dir) => {
							if (dir) openTab(looseRepoId(dir), dir);
						})
					}
				>
					Open repository…
				</DropdownMenuItem>
				{projects.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<div className="px-1 py-1">
							<Input
								autoFocus
								value={filter}
								onChange={(e) => setFilter(e.target.value)}
								// The menu's typeahead would steal every letter; only the keys
								// that move into the list or close it reach it.
								onKeyDown={(e) => {
									if (e.key !== 'ArrowDown' && e.key !== 'Escape') e.stopPropagation();
									if (e.key === 'Enter' && shown[0]) {
										openTab(shown[0].id, shown[0].realPath);
										setMenuOpen(false);
										setFilter('');
									}
								}}
								placeholder="Filter projects…"
								aria-label="Filter projects"
								data-testid="git-open-filter"
								className="h-7 text-sm"
							/>
						</div>
						{shown.length === 0 && (
							<p className="px-2 py-1.5 text-muted-foreground text-xs">No project matches.</p>
						)}
					</>
				)}
				{shown.map((p) => (
					<DropdownMenuItem key={p.id} onSelect={() => openTab(p.id, p.realPath)}>
						<ProjectIcon name={p.displayName} size={16} />
						{p.displayName}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
