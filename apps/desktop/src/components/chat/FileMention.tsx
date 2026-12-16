import { cmd } from '@lib/tauri';
import { Button } from '@locus/ui';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';

// Keep list_dir work bounded (F12). Resolve typed folders through actual entries
// so the draft can never supply an absolute path or a parent traversal.
async function projectFiles(cwd: string, folder: string, signal: AbortSignal) {
	let root = cwd;
	let prefix = '';
	for (const segment of folder.split('/').filter(Boolean)) {
		signal.throwIfAborted();
		const { entries } = await cmd.listDir(root, cwd);
		const next = entries.find((e) => e.isDir && !e.isSymlink && !e.ignored && e.name === segment);
		if (!next) return { paths: [], partial: false };
		root = next.path;
		prefix += `${next.name}/`;
	}
	const queue = [{ root, prefix }];
	const paths: string[] = [];
	let partial = false;
	for (const dir of queue) {
		signal.throwIfAborted();
		const listing = await cmd.listDir(dir.root, cwd).catch(() => null);
		if (!listing) {
			if (dir.root === root) throw new Error('Cannot list this folder.');
			partial = true;
			continue;
		}
		partial ||= listing.truncated;
		for (const entry of listing.entries) {
			if (entry.ignored || entry.isSymlink || /[\r\n]/.test(entry.name)) continue;
			const path = dir.prefix + entry.name;
			if (!entry.isDir) paths.push(path);
			else if (
				queue.length < 40 &&
				!['node_modules', '.git', '.venv', 'target'].includes(entry.name)
			)
				queue.push({ root: entry.path, prefix: `${path}/` });
			else partial = true;
			if (paths.length >= 5000) return { paths, partial: true };
		}
	}
	return { paths, partial };
}

export function FileMention({
	cwd,
	draft,
	onDraft,
	focus,
}: {
	cwd: string;
	draft: string;
	onDraft: (s: string) => void;
	focus: () => void;
}) {
	const token = /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1];
	const active =
		!!cwd && token !== undefined && !/^(claude|codex|opencode|antigravity)$/i.test(token);
	const term = (token ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
	const folder = term.slice(0, term.lastIndexOf('/') + 1);
	const files = useQuery({
		queryKey: ['chat-file-mentions', cwd, folder],
		queryFn: ({ signal }) => projectFiles(cwd, folder, signal),
		enabled: active,
		staleTime: 30_000,
		retry: false,
	});
	if (!active) return null;
	const needle = term.toLowerCase();
	const matches = files.data?.paths
		.filter((path) => path.toLowerCase().includes(needle))
		.slice(0, 6);
	return (
		<section
			aria-label="Project files"
			className="max-h-40 overflow-auto text-xs text-muted-foreground"
		>
			{files.isPending && 'Finding files…'}
			{files.isError && 'Cannot list this folder.'}
			{files.isSuccess && !matches?.length && 'No matching files.'}
			{matches?.map((path) => (
				<Button
					key={path}
					type="button"
					variant="ghost"
					size="sm"
					className="flex h-7 w-full justify-start gap-2 px-2 font-mono text-xs"
					title={path}
					onClick={() => {
						const reference = /[\s"]/.test(path) ? JSON.stringify(path) : path;
						onDraft(`${draft.slice(0, draft.lastIndexOf('@'))}@${reference} `);
						focus();
					}}
				>
					<FileText className="size-3.5 shrink-0" />
					<span className="truncate">{path}</span>
				</Button>
			))}
			{files.data?.partial && (
				<p>Partial results. Type a folder followed by / to narrow the search.</p>
			)}
		</section>
	);
}
