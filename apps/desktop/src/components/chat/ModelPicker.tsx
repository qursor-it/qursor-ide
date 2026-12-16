import { deferredLocalStorage } from '@lib/persistStorage';
import type { ChatProvider } from '@locus/types';
import { Button, IconButton, Input, Popover, PopoverContent, PopoverTrigger, cn } from '@locus/ui';
import { Check, ChevronDown, Star } from 'lucide-react';
import { useId, useState } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type Favorites = Partial<Record<ChatProvider, string[]>>;

const useFavorites = create<Favorites>()(
	persist(() => ({}), {
		name: 'locus.modelFavorites',
		storage: deferredLocalStorage<Favorites>(),
	}),
);

interface ModelPickerProps {
	value: string;
	options: { id: string; name: string }[];
	disabled: boolean;
	onChange: (id: string) => void;
	provider: ChatProvider;
}

function revealOption(node: HTMLButtonElement | null) {
	node?.scrollIntoView({ block: 'nearest' });
}

export function ModelPicker({ value, options, disabled, onChange, provider }: ModelPickerProps) {
	const listId = useId();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [cursor, setCursor] = useState<string | null>(null);
	const saved = useFavorites((state) => state[provider]);
	const favorites = new Set(Array.isArray(saved) ? saved : []);
	const needle = query.trim().toLowerCase();
	const visible = options
		.filter(
			({ id, name }) => name.toLowerCase().includes(needle) || id.toLowerCase().includes(needle),
		)
		.sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)));
	const active = visible.find((item) => item.id === cursor) ?? visible[0];

	function toggle(id: string) {
		if (favorites.has(id)) favorites.delete(id);
		else favorites.add(id);
		useFavorites.setState({ [provider]: [...favorites] });
		setCursor(id);
	}

	function select(id: string) {
		if (disabled) return;
		setOpen(false);
		onChange(id);
	}

	function changeOpen(next: boolean) {
		setQuery('');
		setCursor(value);
		setOpen(next);
	}

	return (
		<Popover open={open && !disabled} onOpenChange={changeOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					role="combobox"
					aria-label="Model"
					aria-expanded={open && !disabled}
					aria-controls={`${listId}-dialog`}
					aria-haspopup="dialog"
					variant="ghost"
					disabled={disabled}
					className="min-w-0 max-w-full gap-1.5 px-2 text-xs hover:bg-secondary sm:max-w-44"
					onKeyDown={(event) => {
						if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
							event.preventDefault();
							changeOpen(true);
						}
					}}
				>
					<span className="truncate">
						{options.find((item) => item.id === value)?.name ?? 'Model'}
					</span>
					<ChevronDown aria-hidden className="text-muted-foreground" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				id={`${listId}-dialog`}
				side="top"
				aria-label="Choose model"
				className="flex max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1rem)] flex-col gap-1 p-1.5"
			>
				<Input
					aria-label="Search models"
					placeholder="Search models"
					role="combobox"
					aria-expanded
					aria-autocomplete="list"
					aria-controls={listId}
					aria-activedescendant={active && `${listId}-${visible.indexOf(active)}`}
					className="h-8 shrink-0 text-xs"
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setCursor(null);
					}}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === 'Enter') {
							event.preventDefault();
							if (active) select(active.id);
						} else if (active && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
							event.preventDefault();
							const step = event.key === 'ArrowDown' ? 1 : -1;
							const index = (visible.indexOf(active) + step + visible.length) % visible.length;
							setCursor(visible[index].id);
						}
					}}
				/>
				<div role="listbox" aria-label="Models" id={listId} className="max-h-64 overflow-y-auto">
					{visible.map((item, index) => {
						const { id, name } = item;
						const favorite = favorites.has(id);
						return (
							<div
								key={id}
								className={cn(
									'flex items-center rounded-md pr-1 hover:bg-secondary',
									item === active && 'bg-secondary',
								)}
							>
								<Button
									type="button"
									role="option"
									id={`${listId}-${index}`}
									aria-label={name}
									aria-selected={id === value}
									tabIndex={-1}
									ref={item === active ? revealOption : undefined}
									variant="ghost"
									className="h-auto min-h-7 min-w-0 flex-1 justify-start px-2 py-1 text-left hover:bg-transparent"
									onClick={() => select(id)}
								>
									<Check aria-hidden className={id !== value ? 'invisible' : undefined} />
									<span className="min-w-0">
										<span className="block truncate">{name}</span>
										{id && id.toLowerCase() !== name.toLowerCase() && (
											<span
												className="block truncate font-mono text-xs text-muted-foreground"
												title={id}
											>
												{id}
											</span>
										)}
									</span>
								</Button>
								<IconButton
									type="button"
									size="md"
									aria-label={`Favorite ${name}`}
									aria-pressed={favorite}
									onClick={() => toggle(id)}
								>
									<Star
										aria-hidden
										className={favorite ? 'fill-current text-primary' : undefined}
									/>
								</IconButton>
							</div>
						);
					})}
				</div>
				{!visible.length && (
					<p role="status" className="p-2 text-xs text-muted-foreground">
						No matching models
					</p>
				)}
			</PopoverContent>
		</Popover>
	);
}
