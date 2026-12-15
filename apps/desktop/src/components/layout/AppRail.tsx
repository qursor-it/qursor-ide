import { ModeSwitch } from '@components/layout/ModeSwitch';
import { IconButton } from '@locus/ui';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { useChordTitle } from '@hooks/useShortcuts';
import { Settings } from 'lucide-react';

export function AppRail({ children }: { children: React.ReactNode }) {
	const settings = useSettingsModal();
	const settingsTitle = useChordTitle('Settings', 'openSettings');

	return (
		<nav aria-label="App" data-testid="app-rail" className="flex min-w-0 flex-1 items-center gap-2">
			<ModeSwitch />
			{children}
			<IconButton
				size="md"
				aria-label="Settings"
				title={settingsTitle}
				data-testid="open-settings"
				onClick={() => settings.open()}
				className="size-9 rounded-lg"
			>
				<Settings />
			</IconButton>
		</nav>
	);
}
