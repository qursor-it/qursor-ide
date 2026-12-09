import { IconButton } from '@factorai/ui';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';

/** One screen: a header with back and a title, the body scrolling under it. */
export function Page({
	title,
	back,
	action,
	children,
}: {
	title: string;
	back?: () => void;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex h-full flex-col bg-background text-foreground">
			<header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
				{back && (
					<IconButton size="md" aria-label="Back" onClick={back} className="size-12">
						<ArrowLeft />
					</IconButton>
				)}
				<h1 className="min-w-0 flex-1 truncate text-base font-medium">{title}</h1>
				{action}
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto p-4">{children}</main>
		</div>
	);
}

/** A tappable row: 48 px high at least, the touch target Android asks for. */
export const ROW = 'h-auto min-h-12 w-full justify-start py-3 text-left';
