import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
	createRoute,
	createHashHistory,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router';
import { installQueryFocusListener } from '@lib/queryFocus';
import { revealWindow } from '@lib/windowReveal';
import { useEffect } from 'react';
import { ErrorBoundary } from './components/layout/ErrorBoundary';
import { reviewRoute } from './routes/review';
import { hostProjectRoute } from './routes/hostProject';
import { indexRoute } from './routes/index';
import { projectRoute } from './routes/project';
import { pullRequestRoute } from './routes/pullRequest';
import { rootRoute } from './routes/__root';
import { searchRoute } from './routes/search';
import { sessionRoute } from './routes/session';

const conversationRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/projects/$projectId/chats/$chatId',
	component: () => null,
});
const routeTree = rootRoute.addChildren([
	indexRoute,
	conversationRoute,
	projectRoute,
	hostProjectRoute,
	sessionRoute,
	pullRequestRoute,
	searchRoute,
	reviewRoute,
]);

const router = createRouter({ routeTree, history: createHashHistory() });

declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router;
	}
}

// **Before the client, because the client reads it as soon as an observer
// mounts.** What "focused" means in a desktop window is not what the default
// listener thinks (PERF-11) — see `lib/queryFocus`.
installQueryFocusListener();

const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			// Left off as a default: most queries here are driven by an event or a
			// poll, and a refetch of everything on every alt-tab is not what this
			// app wants. The polled ones opt in for themselves.
			refetchOnWindowFocus: false,
			staleTime: 1000,
		},
	},
});

/**
 * The boundary sits **outside** the providers, not inside them. A crash while
 * constructing the router or the query client is exactly the kind this has to
 * catch, and a boundary nested under them would go down with them.
 */
export function App() {
	// The root's effect runs after every child's, so this is the first commit of
	// the whole tree — fallback included if a child threw (PERF-22).
	useEffect(() => revealWindow(), []);
	return (
		<ErrorBoundary>
			<QueryClientProvider client={queryClient}>
				<RouterProvider router={router} />
			</QueryClientProvider>
		</ErrorBoundary>
	);
}
