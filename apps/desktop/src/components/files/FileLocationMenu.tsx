import type { ReactElement } from 'react';
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuTrigger,
	ContextMenuItem,
	toast,
} from '@locus/ui';
import { FolderOpen, Globe } from 'lucide-react';
import { cmd } from '@lib/tauri';
import { formatError } from '@lib/errors';
import { isMacOS, isWindows } from '@lib/platform';

// Keep in sync with services/reveal.rs (F7).
const browserFile =
	/\.(?:html?|xhtml|svg|pdf|txt|json|xml|png|jpe?g|gif|webp|avif|bmp|ico|mp3|wav|ogg|mp4|webm|m4a)$/i;
export function FileLocationItems({ path, isDir = false }: { path: string; isDir?: boolean }) {
	const target = isMacOS() ? 'Finder' : isWindows() ? 'File Explorer' : 'file manager';
	function run(action: (path: string) => Promise<void>) {
		void action(path).catch((e) => toast.error(formatError(e)));
	}
	return (
		<>
			{!isDir && browserFile.test(path) && (
				<ContextMenuItem onSelect={() => run(cmd.openFileInBrowser)}>
					<Globe />
					Open in browser
				</ContextMenuItem>
			)}
			<ContextMenuItem onSelect={() => run(cmd.revealInFileManager)}>
				<FolderOpen />
				Reveal in {target}
			</ContextMenuItem>
		</>
	);
}

export function FileLocationMenu({ path, children }: { path: string; children: ReactElement }) {
	return (
		<ContextMenu>
			<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
			<ContextMenuContent>
				<FileLocationItems path={path} />
			</ContextMenuContent>
		</ContextMenu>
	);
}
