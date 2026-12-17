import { useMinuteClock } from '@hooks/useMinuteClock';
import { useState } from 'react';
import { useUsageStore } from '@store/usageStore';
import { formatPercent, formatCountdown, levelOf, windowAt } from '@lib/usage';
import type { TaskbarWidgetConfig } from '@locus/types';
import {
	Button,
	IconButton,
	Input,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	SettingRow,
	Switch,
} from '@locus/ui';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { agentName } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import {
	FONT_PX_RANGE,
	hasDefaultGeometry,
	moveAgent,
	profilesFor,
	withDefaultGeometry,
} from '@lib/taskbarWidget';

interface TaskbarWidgetSettingsProps {
	value: TaskbarWidgetConfig;
	onChange: (value: TaskbarWidgetConfig) => void;
}

const SHOW_SWITCHES: readonly {
	key: keyof TaskbarWidgetConfig['show'];
	label: string;
}[] = [
	{ key: 'fiveHourBar', label: '5-hour bar' },
	{ key: 'fiveHourPercent', label: '5-hour percentage' },
	{ key: 'fiveHourReset', label: '5-hour reset countdown' },
	{ key: 'weeklyBar', label: 'Weekly bar' },
	{ key: 'weeklyPercent', label: 'Weekly percentage' },
	{ key: 'weeklyReset', label: 'Weekly reset countdown' },
];

/** The value used for "the agent's default profile" in the profile picker: a
 *  select item cannot carry an empty value. */
const DEFAULT_PROFILE = '__default__';

/**
 * The taskbar widget's layout, under the usage section's widget switch. Edits
 * the draft like every other row: nothing reaches the widget until Save, which
 * writes it through `set_taskbar_widget_config`. The widget's position and size
 * are not fields here: they are dragged on the taskbar itself, and this form
 * only offers to put them back.
 */
export function TaskbarWidgetSettings({ value, onChange }: TaskbarWidgetSettingsProps) {
	const hasAntigravity = useUsageStore((s) => s.usage.some((u) => u.source === 'antigravityCli'));
	const [initialWidth] = useState(value.width);
	const profiles = useQuery({
		queryKey: queryKeys.profiles(),
		queryFn: () => cmd.listProfiles(),
		retry: false,
	});
	const patch = (changes: Partial<TaskbarWidgetConfig>) => onChange({ ...value, ...changes });
	const setAgent = (index: number, changes: Partial<TaskbarWidgetConfig['agents'][number]>) =>
		patch({ agents: value.agents.map((a, i) => (i === index ? { ...a, ...changes } : a)) });
	const setColor = (changes: Partial<TaskbarWidgetConfig['colors']>) =>
		patch({ colors: { ...value.colors, ...changes } });

	return (
		<div data-testid="settings-widget" className="mt-1 space-y-1 border-border border-l pl-4">
			<h3 className="pt-2 font-medium text-muted-foreground text-xs uppercase tracking-wider">
				Taskbar widget
			</h3>
			<div className="divide-y divide-border">
				<SettingRow
					label="Orbit display"
					stacked
					description="Auto adjusts as you drag the edges. Hover for details or right-click to refresh."
				>
					<ChoiceRow
						id="density"
						label="Detail"
						value={value.density}
						options={[
							['auto', 'Auto'],
							['extended', 'Extended'],
							['compact', 'Compact'],
							['mini', 'Mini'],
							['micro', 'Micro'],
							['classic', 'Classic bars'],
						]}
						onChange={(density) =>
							patch({
								density,
								width:
									density === 'auto' || density === 'classic'
										? initialWidth
										: { extended: 560, compact: 300, mini: 180, micro: 112 }[density],
							})
						}
					/>
					{value.density !== 'classic' && <OrbitPreview value={value} />}
				</SettingRow>
				<SettingRow
					label="Show"
					stacked
					description="Enable Weekly percentage or Weekly bar to see 7d in every size. In tight spaces, the outer ring shows 5h and the inner ring shows 7d."
				>
					<div className="grid grid-cols-2 gap-x-6 gap-y-1.5">
						{SHOW_SWITCHES.map(({ key, label }) => (
							<label key={key} className="flex items-center justify-between gap-2 text-xs">
								{label}
								<Switch
									data-testid={`settings-widget-show-${key}`}
									checked={value.show[key]}
									onCheckedChange={(v) => patch({ show: { ...value.show, [key]: v } })}
								/>
							</label>
						))}
					</div>
				</SettingRow>

				<SettingRow
					label="Agents"
					stacked
					description="Which agents the widget lists, in this order, and the profile each one reads. The default profile follows the one you set in Profiles."
				>
					<div className="space-y-1.5">
						{value.agents.map((slot, index) => {
							const name = slot.agent === 'antigravity' ? 'Antigravity' : agentName(slot.agent);
							const options =
								slot.agent === 'antigravity' ? [] : profilesFor(profiles.data ?? [], slot.agent);
							// A profile that is gone shows as the default, as the widget draws it.
							const picked = options.some((p) => p.id === slot.profileId)
								? (slot.profileId ?? DEFAULT_PROFILE)
								: DEFAULT_PROFILE;
							return (
								<div
									key={slot.agent}
									data-testid={`settings-widget-agent-${slot.agent}`}
									className="flex items-center gap-2 text-xs"
								>
									<Switch
										aria-label={`Show ${name}`}
										data-testid={`settings-widget-agent-${slot.agent}-visible`}
										checked={slot.visible}
										onCheckedChange={(v) => setAgent(index, { visible: v })}
									/>
									<span className="w-20 shrink-0">{name}</span>
									{slot.agent === 'antigravity' ? (
										<span
											className="w-44 text-muted-foreground"
											title="Uses the signed-in CLI account and the most consumed group for each window. Requires agy 1.5.22 or later. Run agy usage --json to check."
										>
											{hasAntigravity ? 'CLI account' : 'CLI · No reading yet'}
										</span>
									) : (
										<Select
											value={picked}
											onValueChange={(v) =>
												setAgent(index, { profileId: v === DEFAULT_PROFILE ? null : v })
											}
										>
											<SelectTrigger
												aria-label={`${name} profile`}
												data-testid={`settings-widget-agent-${slot.agent}-profile`}
												className="w-44"
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value={DEFAULT_PROFILE}>Default profile</SelectItem>
												{options.map((p) => (
													<SelectItem key={p.id} value={p.id}>
														{p.name}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									)}
									<IconButton
										size="md"
										aria-label={`Move ${name} up`}
										title="Move up"
										disabled={index === 0}
										onClick={() => patch({ agents: moveAgent(value.agents, index, -1) })}
									>
										<ArrowUp />
									</IconButton>
									<IconButton
										size="md"
										aria-label={`Move ${name} down`}
										title="Move down"
										disabled={index === value.agents.length - 1}
										onClick={() => patch({ agents: moveAgent(value.agents, index, 1) })}
									>
										<ArrowDown />
									</IconButton>
								</div>
							);
						})}
					</div>
				</SettingRow>

				<ChoiceRow
					id="layout"
					label="Layout"
					description="Orbit groups agents in pairs or puts them on one line."
					value={value.layout}
					options={[
						['rows', 'Rows'],
						['inline', 'Inline'],
					]}
					onChange={(layout) => patch({ layout })}
				/>
				{value.density === 'classic' && (
					<ChoiceRow
						id="labels"
						label="Agent labels"
						value={value.labels}
						options={[
							['letter', 'Initials'],
							['name', 'Full names'],
						]}
						onChange={(labels) => patch({ labels })}
					/>
				)}
				<SettingRow
					label="Font size"
					htmlFor="settings-widget-font"
					description="In pixels. Rows grow with it, up to the taskbar's height."
				>
					<Input
						id="settings-widget-font"
						data-testid="settings-widget-font"
						className="w-16"
						type="number"
						min={FONT_PX_RANGE.min}
						max={FONT_PX_RANGE.max}
						value={value.fontPx}
						onChange={(e) => {
							const n = Number(e.target.value);
							if (Number.isFinite(n) && e.target.value !== '') patch({ fontPx: n });
						}}
					/>
				</SettingRow>
				<ChoiceRow
					id="theme"
					label="Text colour"
					description="Follow the system, or say which taskbar the text is drawn for."
					value={value.theme}
					options={[
						['auto', 'Follow system'],
						['light', 'Light taskbar (dark text)'],
						['dark', 'Dark taskbar (light text)'],
					]}
					onChange={(theme) => patch({ theme })}
				/>
				<SettingRow
					label="Background"
					htmlFor="settings-widget-background"
					description="A rounded backing in the opposite colour of the text, from 0 (none) to 100%."
				>
					<div className="flex items-center gap-1.5">
						<Input
							id="settings-widget-background"
							data-testid="settings-widget-background"
							className="w-16"
							type="number"
							min={0}
							max={100}
							value={Math.round(value.backgroundOpacity * 100)}
							onChange={(e) => {
								const n = Number(e.target.value);
								if (Number.isFinite(n) && e.target.value !== '')
									patch({ backgroundOpacity: Math.min(100, Math.max(0, n)) / 100 });
							}}
						/>
						<span className="text-muted-foreground text-xs">%</span>
					</div>
				</SettingRow>
				<SettingRow
					label="Bar colours"
					stacked
					description="Warning and critical colours apply to the widget only; the IDE keeps its own. The normal colour is the text colour, a little dimmed, unless you pick one."
				>
					<div className="flex flex-wrap items-center gap-4 text-xs">
						<ColorField
							id="warn"
							label="Warning"
							value={value.colors.warn}
							onChange={(warn) => setColor({ warn })}
						/>
						<ColorField
							id="critical"
							label="Critical"
							value={value.colors.critical}
							onChange={(critical) => setColor({ critical })}
						/>
						<div className="flex items-center gap-1.5">
							{value.colors.normal === null ? (
								<Button
									variant="outline"
									size="sm"
									data-testid="settings-widget-color-normal-custom"
									onClick={() => setColor({ normal: '#9CA3AF' })}
								>
									Normal: default
								</Button>
							) : (
								<>
									<ColorField
										id="normal"
										label="Normal"
										value={value.colors.normal}
										onChange={(normal) => setColor({ normal })}
									/>
									<Button
										variant="outline"
										size="sm"
										data-testid="settings-widget-color-normal-default"
										onClick={() => setColor({ normal: null })}
									>
										Use default
									</Button>
								</>
							)}
						</div>
					</div>
				</SettingRow>
				<ChoiceRow
					id="click"
					label="Click"
					description="What a click on the widget does. Drag it to move it; drag its left or right edge to resize it."
					value={value.click}
					options={[
						['focus', 'Open Locus'],
						['details', 'Open usage details'],
						['none', 'Nothing'],
					]}
					onChange={(click) => patch({ click })}
				/>
				<SettingRow
					label="Position and size"
					description="Put the widget back beside the system tray at its original width."
				>
					<Button
						variant="outline"
						size="sm"
						data-testid="settings-widget-reset"
						disabled={hasDefaultGeometry(value)}
						onClick={() => onChange(withDefaultGeometry(value))}
					>
						Reset position and size
					</Button>
				</SettingRow>
			</div>
		</div>
	);
}

function ChoiceRow<T extends string>({
	id,
	label,
	description,
	value,
	options,
	onChange,
}: {
	id: string;
	label: string;
	description?: string;
	value: T;
	options: readonly (readonly [T, string])[];
	onChange: (value: T) => void;
}) {
	return (
		<SettingRow label={label} htmlFor={`settings-widget-${id}`} description={description}>
			<Select value={value} onValueChange={(v) => onChange(v as T)}>
				<SelectTrigger
					id={`settings-widget-${id}`}
					data-testid={`settings-widget-${id}`}
					className="w-52"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map(([option, text]) => (
						<SelectItem key={option} value={option} data-testid={`settings-widget-${id}-${option}`}>
							{text}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

function ColorField({
	id,
	label,
	value,
	onChange,
}: {
	id: string;
	label: string;
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<label className="flex items-center gap-1.5">
			{label}
			<Input
				type="color"
				data-testid={`settings-widget-color-${id}`}
				className="h-7 w-10 p-0.5"
				value={value}
				onChange={(e) => onChange(e.target.value.toUpperCase())}
			/>
		</label>
	);
}

function OrbitPreview({ value }: { value: TaskbarWidgetConfig }) {
	const usage = useUsageStore((s) => s.usage);
	const thresholds = useUsageStore((s) => s.thresholds);
	const now = useMinuteClock();
	const rows = value.agents
		.filter((a) => a.visible)
		.flatMap((a) => {
			const readings = usage.filter((u) => u.agent === a.agent);
			const u =
				readings.find((u) => u.profileId === a.profileId) ?? readings.find((u) => u.isDefault);
			return u ? [u] : [];
		});
	const room = (value.width * 11) / value.fontPx;
	const cell = room / Math.max(1, Math.ceil(rows.length / (value.layout === 'inline' ? 1 : 2)));
	const mode =
		value.density === 'micro' || room < 150 || cell < 72
			? 'Micro'
			: value.density === 'mini' || room < 280 || cell < 140
				? 'Mini'
				: value.density === 'compact' || room < 540 || cell < 270
					? 'Compact'
					: 'Extended';
	const micro = mode === 'Micro';
	const weekly = value.show.weeklyBar || value.show.weeklyPercent;
	const dual = weekly && (value.show.fiveHourBar || value.show.fiveHourPercent);
	const weekPct = value.show.weeklyPercent && (mode === 'Extended' || cell >= 117);
	const weekRing = value.show.weeklyBar || (weekly && !weekPct);
	const paired = micro ? dual : mode !== 'Extended' && value.show.fiveHourBar && weekRing;
	const short = mode === 'Mini' || (mode === 'Compact' && weekly && cell < 161);
	return (
		<div
			data-testid="orbit-preview"
			className="mt-2 rounded-xl border border-border bg-muted/40 p-3"
		>
			<div className="mb-2 flex justify-between text-muted-foreground text-xs">
				<span>
					Preview · {mode}
					{paired ? ' · Outer 5h / Inner 7d' : ''}
				</span>
				<span>{Math.round(value.width)} px</span>
			</div>
			<div className="overflow-x-auto">
				<div
					className={`grid w-max grid-flow-col gap-x-4 gap-y-1.5 tabular-nums ${!micro && value.layout === 'rows' && rows.length > 1 ? 'grid-rows-2' : ''}`}
					style={{ fontSize: value.fontPx }}
				>
					{!rows.length && <span>No readings yet</span>}
					{rows.map((u) => {
						const primary = windowAt(u.fiveHour, now, u.agent);
						const week = windowAt(u.weekly, now, u.agent);
						const letter = { claude: 'C', codex: 'X', opencode: 'O', antigravity: 'A' }[u.agent];
						const pct = micro && weekly && !dual ? week?.usedPercent : primary?.usedPercent;
						const color = (p: number) =>
							({
								ok: value.colors.normal ?? 'currentColor',
								warn: value.colors.warn,
								critical: value.colors.critical,
							})[levelOf(p, thresholds)];
						const arc = (p: number | undefined, r: number, period: string) => (
							<g data-period={period} fill="none" strokeWidth={r === 9 ? 2.5 : 4}>
								<circle cx="16" cy="16" r={r} stroke="currentColor" opacity=".2" />
								{p !== undefined && p > 0 && (
									<circle
										cx="16"
										cy="16"
										r={r}
										stroke={color(p)}
										pathLength="100"
										strokeDasharray={`${Math.min(p, 100)} 100`}
										transform="rotate(-90 16 16)"
										strokeLinecap="round"
									/>
								)}
							</g>
						);
						const ring = (p: number | undefined, isWeek = false) => (
							<svg
								width={micro ? 28 : 16}
								height={micro ? 28 : 16}
								viewBox="0 0 32 32"
								aria-hidden="true"
							>
								{arc(p, 14, isWeek ? '7d' : '5h')}
								{paired && !isWeek && arc(week?.usedPercent, 9, '7d')}
								{micro && (
									<text
										x="16"
										y="20"
										fontSize={paired ? 9 : 12}
										textAnchor="middle"
										fill="currentColor"
									>
										{letter}
									</text>
								)}
							</svg>
						);
						return (
							<div key={u.agent} className="flex items-center gap-1.5">
								{!micro && (
									<span>
										{short
											? letter
											: {
													claude: 'Claude',
													codex: 'Codex',
													opencode: 'OpenCode',
													antigravity: mode === 'Compact' ? 'Antigrav' : 'Antigravity',
												}[u.agent]}
									</span>
								)}
								{(micro || value.show.fiveHourBar) && ring(pct, micro && weekly && !dual)}
								{!micro &&
									value.show.fiveHourPercent &&
									(pct === undefined ? '--' : formatPercent(pct))}
								{(mode === 'Extended' || (mode === 'Compact' && (!weekly || cell >= 187))) &&
									value.show.fiveHourReset &&
									primary?.resetsAt && (
										<span className="text-muted-foreground">
											{formatCountdown(primary.resetsAt, now)
												.split(' ')
												.slice(0, mode === 'Compact' ? 1 : 2)
												.join(' ')}
										</span>
									)}
								{!micro && (
									<>
										{weekRing && !paired && ring(week?.usedPercent, true)}
										{weekPct && (
											<span data-period="7d">
												7d {week ? formatPercent(week.usedPercent) : '--'}
											</span>
										)}
										{mode === 'Extended' && value.show.weeklyReset && week?.resetsAt && (
											<span className="text-muted-foreground">
												{formatCountdown(week.resetsAt, now)}
											</span>
										)}
									</>
								)}
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
