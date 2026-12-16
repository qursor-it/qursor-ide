import { Button, IconButton } from '@locus/ui';
import { Check, Minus, Plus } from 'lucide-react';
import type { ReactNode } from 'react';

interface Choice<T> {
	id: T;
	label: string;
	description?: string;
	preview?: ReactNode;
}
export function SettingChoices<T extends string | boolean>({
	title,
	hint,
	testId,
	value,
	options,
	onChange,
}: {
	title: string;
	hint?: string;
	testId: string;
	value: T;
	options: readonly Choice<T>[];
	onChange: (id: T) => void;
}) {
	return (
		<fieldset className="min-w-0 pb-5" data-testid={testId}>
			<legend className="text-sm font-medium">{title}</legend>
			{hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
			<div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-3">
				{options.map(({ id, label, description, preview }) => (
					<Button
						key={String(id)}
						type="button"
						variant="outline"
						aria-pressed={value === id}
						data-testid={`${testId}-${id}`}
						onClick={() => onChange(id)}
						className="h-auto min-w-0 flex-col items-stretch justify-start gap-1 rounded-xl p-3 text-left whitespace-normal hover:bg-primary/5 hover:text-foreground aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary"
					>
						{preview && (
							<span
								aria-hidden="true"
								className="mb-1 flex min-h-16 items-center justify-center rounded-md bg-primary/5 p-2 font-mono text-lg text-foreground"
							>
								{preview}
							</span>
						)}
						<span
							className={
								value === id ? 'flex items-center justify-between gap-1 text-primary' : 'flex'
							}
						>
							{label}
							{value === id && <Check />}
						</span>
						{description && (
							<span className="text-xs font-normal text-muted-foreground">{description}</span>
						)}
					</Button>
				))}
			</div>
		</fieldset>
	);
}
export function StepControls({
	label,
	values,
	value,
	onChange,
	children,
}: {
	label: string;
	values: readonly number[];
	value: number;
	onChange: (n: number) => void;
	children: ReactNode;
}) {
	const i = values.indexOf(value);
	return (
		<div className="flex items-center gap-1">
			<IconButton
				aria-label={`Decrease ${label}`}
				disabled={i <= 0}
				onClick={() => onChange(values[i - 1])}
			>
				<Minus />
			</IconButton>
			{children}
			<IconButton
				aria-label={`Increase ${label}`}
				disabled={i < 0 || i >= values.length - 1}
				onClick={() => onChange(values[i + 1])}
			>
				<Plus />
			</IconButton>
		</div>
	);
}
export function EditorChoices({
	inline,
	expanded,
	onInline,
	onExpanded,
}: {
	inline: boolean;
	expanded: boolean;
	onInline: (v: boolean) => void;
	onExpanded: (v: boolean) => void;
}) {
	const before = <span className="flex-1 bg-git-deleted/10 p-1 text-git-deleted">- oldName</span>;
	const after = <span className="flex-1 bg-git-added/10 p-1 text-git-added">+ newName</span>;
	return (
		<>
			<SettingChoices
				title="Diff layout"
				hint="Choose how changes appear when you open a file."
				testId="settings-diff-inline"
				value={inline}
				onChange={onInline}
				options={[
					{
						id: false,
						label: 'Side by side',
						preview: (
							<span className="flex w-full gap-1 text-xs">
								{before}
								{after}
							</span>
						),
					},
					{
						id: true,
						label: 'Inline',
						preview: (
							<span className="flex w-full flex-col text-xs">
								{before}
								{after}
							</span>
						),
					},
				]}
			/>
			<SettingChoices
				title="Markdown frontmatter"
				hint="You can still expand or collapse metadata in each document."
				testId="settings-frontmatter-open"
				value={expanded}
				onChange={onExpanded}
				options={[
					{
						id: false,
						label: 'Collapsed',
						preview: (
							<span className="text-xs">
								&rsaquo; Metadata &middot; 2 fields
								<br /># Project notes
							</span>
						),
					},
					{
						id: true,
						label: 'Expanded',
						preview: (
							<span className="text-xs">
								&or; Metadata
								<br />
								title: Project notes
								<br />
								status: draft
							</span>
						),
					},
				]}
			/>
		</>
	);
}
