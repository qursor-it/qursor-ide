import { Button } from '@locus/ui';
import { useChatLaunch } from '@store/chatLaunch';
import { useSidebarStore } from '@store/sidebarStore';
import { BrandIcon, BrandWordmark } from '@components/brand/Brand';
import { FirstRunHero } from '@components/layout/FirstRunHero';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useQuery } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { rootRoute } from './__root';

function IndexView() {
	// The sidebar's own query, read from the same cache: the hero and the list
	// can then never disagree about whether the workspace is empty. The sidebar
	// owns the polling.
	const sidebarQ = useQuery({ queryKey: queryKeys.sidebar(), queryFn: () => cmd.listSidebar() });
	if (sidebarQ.data && sidebarQ.data.length === 0) return <FirstRunHero />;
	return (
		<main className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
			{/* The same lockup as the header, one size up — the name is set one way
			    in this app, not two. */}
			<BrandIcon className="size-[112px]" />
			<h2>
				<BrandWordmark className="text-xl" />
			</h2>
			<p className="text-muted-foreground text-sm">
				Start a chat or reopen a session from Projects.
			</p>
			<div className="flex gap-2">
				<Button variant="outline" onClick={() => useSidebarStore.getState().focusSearch()}>
					Browse projects
				</Button>
				<Button onClick={() => useChatLaunch.getState().show()}>Start a chat</Button>
			</div>
		</main>
	);
}

export const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/',
	component: IndexView,
});
