import { Button, IconButton, Input, SettingRow } from '@locus/ui';
import { formatForDisplay, useHotkeyRecorder } from '@tanstack/react-hotkeys';
import { RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
	type KeymapOverrides,
	type ShortcutAction,
	assignHotkey,
	clearHotkey,
	isOverridden,
	mergeKeymap,
	overridesFrom,
	specsFor,
} from '@lib/keymap';
import { isMacOS } from '@lib/platform';
import { useRecordingStore } from '@store/recordingStore';

interface KeyboardSectionProps {
	/** The draft's overrides, and the only thing this section edits. */
	value: KeymapOverrides;
	onChange: (next: KeymapOverrides) => void;
}

/**
 * The Keyboard section of the settings modal (F28, ADR-0046).
 *
 * **Every edit here is a draft edit**, like every other section: Q24's Save
 * commits it, Cancel discards it, and the nav's dot says this section holds
 * one. That is what makes stealing a chord safe — see below.
 *
 * The rows are the platform's: macOS never shows Quit, because its menu owns
 * `Cmd+Q` and the webview never sees the key.
 */
export function KeyboardSection({ value, onChange }: KeyboardSectionProps) {
	const [query, setQuery] = useState('');
	const platform = isMacOS() ? 'mac' : 'linux';
	const keymap = mergeKeymap(value);
	const [recordingFor, setRecordingFor] = useState<ShortcutAction | null>(null);
	const setRecordingActive = useRecordingStore((s) => s.setActive);

	// Every app binding is suspended while a chord is being captured. Tied to
	// this component's state rather than set by the two callbacks, so an unmount
	// mid-recording — Esc closing the modal — cannot leave the app with its
	// shortcuts switched off.
	useEffect(() => {
		setRecordingActive(recordingFor !== null);
		return () => setRecordingActive(false);
	}, [recordingFor, setRecordingActive]);

	const recorder = useHotkeyRecorder({
		onRecord: (hotkey) => {
			if (recordingFor) onChange(overridesFrom(assignHotkey(keymap, recordingFor, hotkey)));
			setRecordingFor(null);
		},
		// Escape cancels rather than being captured, which is also why Escape can
		// never be bound to anything.
		onCancel: () => setRecordingFor(null),
		// Backspace clears, which is the same thing the row's × does.
		onClear: () => {
			if (recordingFor) onChange(overridesFrom(clearHotkey(keymap, recordingFor)));
			setRecordingFor(null);
		},
	});

	function record(action: ShortcutAction) {
		setRecordingFor(action);
		recorder.startRecording();
	}

	const groups: Record<ShortcutAction, string> = {
		openPalette: 'Navigation',
		focusSidebarSearch: 'Navigation',
		findOrSearch: 'Navigation',
		toggleFilePanel: 'Navigation',
		newSession: 'Sessions',
		closeFocusedTab: 'Sessions',
		nextTab: 'Sessions',
		previousTab: 'Sessions',
		openSettings: 'Application',
		quit: 'Application',
	};
	const matches = specsFor(platform).filter((spec) => {
		const chord = keymap[spec.action];
		const text = `${groups[spec.action]} ${spec.label} ${
			chord ? formatForDisplay(chord, { platform }) : 'Unbound'
		}`;
		return text.toLowerCase().replaceAll(' ', '').includes(query.toLowerCase().replaceAll(' ', ''));
	});
	return (
		<div>
			<Input
				type="search"
				aria-label="Search shortcuts"
				placeholder="Search actions or shortcuts"
				value={query}
				onChange={(e) => setQuery(e.target.value)}
				onKeyDown={(e) => {
					if (
						(e.ctrlKey || e.metaKey || e.altKey) &&
						!['Control', 'Meta', 'Shift', 'Alt', 'AltGraph'].includes(e.key) &&
						!['a', 'c', 'x', 'v'].includes(e.key.toLowerCase())
					) {
						e.preventDefault();
						e.stopPropagation();
						setQuery(
							[
								e.ctrlKey ? 'Ctrl' : '',
								e.metaKey ? 'Meta' : '',
								e.altKey ? 'Alt' : '',
								e.shiftKey ? 'Shift' : '',
								e.key,
							]
								.filter(Boolean)
								.join('+'),
						);
					}
				}}
			/>
			{matches.length === 0 && (
				<p role="status" className="py-4 text-sm">
					No matching shortcuts
				</p>
			)}
			{Array.from(new Set(Object.values(groups)))
				.filter((group) => matches.some((spec) => groups[spec.action] === group))
				.map((group) => (
					<section key={group}>
						<h3 className="settings-caption">{group}</h3>
						<div className="divide-y divide-border">
							{matches
								.filter((spec) => groups[spec.action] === group)
								.map((spec) => {
									const hotkey = keymap[spec.action];
									const recording = recordingFor === spec.action && recorder.isRecording;
									return (
										<SettingRow key={spec.action} label={spec.label}>
											<div className="flex items-center gap-1">
												{/* The chord is the button: clicking it starts the capture,
							    which is one control rather than a label beside an Edit. */}
												<Button
													aria-pressed={recording}
													variant={recording ? 'default' : 'secondary'}
													size="sm"
													data-testid={`shortcut-${spec.action}`}
													className="min-w-24 bg-primary/10 text-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground font-mono text-xs"
													onClick={() => record(spec.action)}
												>
													{recording
														? 'Press keys…'
														: hotkey
															? formatForDisplay(hotkey, { platform })
															: 'Unbound'}
												</Button>
												{/* Only while there is something to reset *to*: a link on a row
							    that already shows the shipped chord is a control that does
							    nothing. */}
												{isOverridden(keymap, spec.action) && (
													<IconButton
														size="sm"
														aria-label={`Reset ${spec.label} to its default`}
														title="Reset to default"
														onClick={() => {
															const next = { ...value };
															delete next[spec.action];
															onChange(next);
														}}
													>
														<RotateCcw />
													</IconButton>
												)}
												{hotkey && (
													<IconButton
														size="sm"
														aria-label={`Unbind ${spec.label}`}
														title="Unbind"
														onClick={() =>
															onChange(overridesFrom(clearHotkey(keymap, spec.action)))
														}
													>
														<X />
													</IconButton>
												)}
											</div>
										</SettingRow>
									);
								})}
						</div>
					</section>
				))}

			<div className="flex items-center justify-between gap-3 py-3">
				<p className="text-muted-foreground text-xs">
					Assigning a chord another action holds takes it, and that row is left unbound. Nothing is
					written until you Save.
				</p>
				<Button
					variant="secondary"
					size="sm"
					data-testid="shortcuts-reset-all"
					disabled={Object.keys(value).length === 0}
					onClick={() => onChange({})}
				>
					Reset all
				</Button>
			</div>
		</div>
	);
}
