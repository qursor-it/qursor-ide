import { WorkspaceLogoSlot } from '@components/brand/Brand';

export function ModeEmpty({ children }: { children: string }) {
	return (
		<div
			data-testid="mode-empty"
			className="flex h-full flex-col items-center gap-3 px-4 text-center text-sm text-muted-foreground"
		>
			<WorkspaceLogoSlot />
			{children}
		</div>
	);
}
