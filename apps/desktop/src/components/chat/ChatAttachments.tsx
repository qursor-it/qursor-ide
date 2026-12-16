import { toCssPoint } from '@lib/droppedPaths';
import { cmd, events } from '@lib/tauri';
import type { ChatAttachment } from '@locus/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	IconButton,
	Input,
} from '@locus/ui';
import { FileText, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

const MiB = 1024 * 1024;
const textLimit = 256 * 1024;
const imageLimit = 5 * MiB;
const imageMime = /^image\/(png|jpeg|webp|gif)$/;
const imageName = /\.(png|jpe?g|webp|gif)$/i;

export function checkAttachments(files: ChatAttachment[]) {
	if (files.length > 4) throw new Error('Attach up to four files.');
	let total = 0,
		text = 0;
	for (const f of files) {
		const bytes =
			(f.data.length * 3) / 4 - (f.data.endsWith('==') ? 2 : f.data.endsWith('=') ? 1 : 0);
		if (!bytes) throw new Error('Empty files cannot be attached.');
		if (!imageMime.test(f.mimeType)) {
			if (!f.mimeType.startsWith('text/') && f.mimeType !== 'application/json')
				throw new Error('Use PNG, JPEG, WebP, GIF or UTF-8 text.');
			text += bytes;
		}
		if (bytes > imageLimit) throw new Error('Each image must be 5 MiB or smaller.');
		total += bytes;
	}
	if (total > 8 * MiB) throw new Error('Attachments must total 8 MiB or less.');
	if (text > textLimit) throw new Error('Text files must total 256 KiB or less.');
}

async function readFile(file: File): Promise<ChatAttachment> {
	const image = imageMime.test(file.type);
	if (file.size > (image ? imageLimit : textLimit))
		throw new Error('Use images up to 5 MiB or text up to 256 KiB.');
	if (!image) {
		const data = new Uint8Array(await file.arrayBuffer());
		if (data.includes(0) || file.type.startsWith('image/'))
			throw new Error('Use PNG, JPEG, WebP, GIF or UTF-8 text.');
		try {
			new TextDecoder('utf-8', { fatal: true }).decode(data);
		} catch {
			throw new Error('Only UTF-8 text documents are supported.');
		}
	}
	const data = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
		reader.onerror = () => reject(new Error('Could not read the file.'));
		reader.readAsDataURL(file);
	});
	return { name: file.name, mimeType: image ? file.type : 'text/plain', data };
}

async function readPath(path: string): Promise<ChatAttachment> {
	const name = path.split(/[\\/]/).at(-1) ?? 'attachment';
	if (imageName.test(name)) {
		const image = await cmd.readImage(path, imageLimit);
		return { name, mimeType: image.mime, data: image.base64 };
	}
	const text = await cmd.readFile(path, textLimit);
	if (text.truncated || text.isBinary || text.lossy)
		throw new Error('Use UTF-8 text files up to 256 KiB.');
	return readFile(new File([text.contents], name, { type: 'text/plain' }));
}

export function useAttachments(busy: boolean) {
	const [files, setFiles] = useState<ChatAttachment[]>([]);
	const [error, setError] = useState('');
	const [reading, setReading] = useState(false);
	const [dragging, setDragging] = useState(false);
	const target = useRef<HTMLDivElement>(null);
	const pending = useRef(false);
	const add = useCallback(
		async (items: (File | string)[]) => {
			if (busy || pending.current) return;
			pending.current = true;
			setReading(true);
			setError('');
			try {
				if (items.length + files.length > 4) throw new Error('Attach up to four files.');
				const next = [...files];
				for (const item of items) {
					next.push(typeof item === 'string' ? await readPath(item) : await readFile(item));
					checkAttachments(next);
				}
				setFiles(next);
			} catch (e) {
				setError(e instanceof Error ? e.message : 'Could not read the file.');
			} finally {
				pending.current = false;
				setReading(false);
			}
		},
		[busy, files],
	);
	useEffect(() => {
		if (busy) return;
		let active = true;
		const listen = events
			.onDragDrop((event) => {
				if (!active) return;
				if (event.type === 'leave') {
					setDragging(false);
					return;
				}
				const point = toCssPoint(event.position, window.devicePixelRatio);
				const hit = !!target.current?.contains(document.elementFromPoint(point.x, point.y));
				setDragging(hit && event.type !== 'drop');
				if (hit && event.type === 'drop') void add(event.paths);
			})
			.catch(() => undefined);
		return () => {
			active = false;
			void listen.then((off) => off?.());
		};
	}, [busy, add]);
	return {
		files,
		error,
		reading,
		dragging,
		target,
		add,
		remove: (index: number) => {
			setFiles(files.filter((_, i) => i !== index));
			setError('');
		},
		restore: (previous: ChatAttachment[]) => {
			setFiles(previous);
			setError('');
		},
		reset: () => {
			setFiles([]);
			setError('');
		},
	};
}

export function AddAttachment({
	disabled,
	add,
}: {
	disabled: boolean;
	add: (files: File[]) => void;
}) {
	const picker = useRef<HTMLInputElement>(null);
	return (
		<>
			<Input
				ref={picker}
				type="file"
				className="hidden"
				multiple
				aria-label="Attach files"
				onChange={(event) => {
					add(Array.from(event.target.files ?? []));
					event.target.value = '';
				}}
			/>
			<IconButton
				aria-label="Add attachment"
				title="Add images or text files"
				size="md"
				className="size-8 justify-center rounded-full border border-border text-secondary-foreground"
				disabled={disabled}
				onClick={() => picker.current?.click()}
			>
				<Plus />
			</IconButton>
		</>
	);
}

function url(file: ChatAttachment) {
	return `data:${file.mimeType};base64,${file.data}`;
}

export function Attachments({
	files,
	remove,
	large = false,
}: {
	files?: ChatAttachment[];
	remove?: (i: number) => void;
	large?: boolean;
}) {
	const [preview, setPreview] = useState<ChatAttachment | null>(null);
	if (!files?.length) return null;
	return (
		<div className="flex flex-wrap items-center gap-2 py-1">
			{files.map((file, i) => (
				<div
					key={`${file.name}-${file.data.length}-${files.slice(0, i).filter((previous) => previous.name === file.name).length}`}
					className="relative max-w-full"
				>
					{imageMime.test(file.mimeType) ? (
						<Button
							variant="outline"
							aria-label={`Preview ${file.name}`}
							className={
								large
									? 'h-auto max-w-full overflow-hidden rounded-xl p-0'
									: 'h-16 w-28 overflow-hidden rounded-xl bg-secondary/30 p-0'
							}
							onClick={() => setPreview(file)}
						>
							<img
								alt={file.name}
								loading="lazy"
								className={
									large ? 'max-h-80 max-w-full object-contain' : 'size-full object-contain'
								}
								src={url(file)}
							/>
						</Button>
					) : (
						<span className="flex h-12 max-w-48 items-center gap-2 rounded-xl border border-border px-3 text-xs">
							<FileText className="size-4 shrink-0" />
							<span className="truncate">{file.name}</span>
						</span>
					)}
					{remove && (
						<IconButton
							aria-label={`Remove ${file.name}`}
							title="Remove"
							className="absolute -top-1 -right-1 rounded-full border border-border bg-card text-foreground"
							onClick={() => remove(i)}
						>
							<X />
						</IconButton>
					)}
				</div>
			))}
			<Dialog
				open={!!preview}
				onOpenChange={(open) => {
					if (!open) setPreview(null);
				}}
			>
				<DialogContent className="w-[96vw] max-w-none">
					<DialogTitle className="truncate pr-6 text-sm">{preview?.name}</DialogTitle>
					<DialogDescription className="sr-only">Image preview</DialogDescription>
					{preview && (
						<img
							src={url(preview)}
							alt={preview.name}
							className="mx-auto h-[80vh] w-full rounded-lg object-contain"
						/>
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
}
