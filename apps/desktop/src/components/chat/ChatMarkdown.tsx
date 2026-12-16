import { openExternally } from '@lib/tauri';
import { IconButton } from '@locus/ui';
import { Check, Copy, CircleAlert } from 'lucide-react';
import { memo, useEffect, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const plugins = [remarkGfm];

function tone(type: string) {
	if (type.startsWith('comment')) return 'text-muted-foreground italic';
	if (type.includes('string')) return 'text-emerald-700 dark:text-emerald-300';
	if (type.includes('keyword')) return 'text-primary font-semibold';
	if (type.includes('number') || type.includes('constant'))
		return 'text-orange-700 dark:text-orange-300';
	return '';
}

async function highlight(source: string, language: string) {
	const { monaco, languageForFile } = await import('../viewer/monaco');
	const id =
		monaco.languages.getLanguages().find((l) => l.id === language)?.id ??
		languageForFile(`file.${language}`);
	if (id === 'plaintext') return source;
	// Load the lazy grammar. Render the tokens as text, never inject generated HTML.
	await monaco.editor.colorize('', id, {});
	const lines = source.split('\n');
	let start = 0;
	return monaco.editor.tokenize(source, id).map((tokens, i) => {
		const line = lines[i] ?? '';
		const key = start;
		start += line.length + 1;
		return (
			<span key={key}>
				{tokens.length
					? tokens.map(({ offset, type }, j) => (
							<span key={offset} className={tone(type)}>
								{line.slice(offset, tokens[j + 1]?.offset)}
							</span>
						))
					: line}
				{i < lines.length - 1 ? '\n' : ''}
			</span>
		);
	});
}

function Syntax({ source, language }: { source: string; language: string }) {
	const [result, setResult] = useState<{ source: string; language: string; nodes: ReactNode }>();
	useEffect(() => {
		if (!language || source.length > 32000) return;
		let active = true;
		const timer = setTimeout(() => {
			void highlight(source, language)
				.then((nodes) => {
					if (active) setResult({ source, language, nodes });
				})
				.catch(() => undefined);
		}, 150);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [source, language]);
	return result?.source === source && result.language === language ? result.nodes : source;
}

function Diff({ source }: { source: string }) {
	let start = 0;
	return source.split('\n').map((line) => {
		const key = start;
		start += line.length + 1;
		const style = line.startsWith('+')
			? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
			: line.startsWith('-')
				? 'bg-destructive/10 text-destructive'
				: line.startsWith('@@')
					? 'text-primary'
					: '';
		return (
			<span key={key} className={`block min-h-[1lh] px-4 ${style}`}>
				{line}
			</span>
		);
	});
}

const CodeBlock = memo(function CodeBlock({
	source,
	language,
}: {
	source: string;
	language: string;
}) {
	const [status, setStatus] = useState('Copy code');
	useEffect(() => {
		if (status === 'Copy code') return;
		const timer = setTimeout(() => setStatus('Copy code'), 2000);
		return () => clearTimeout(timer);
	}, [status]);
	const diff = language === 'diff' || language === 'patch';
	return (
		<div className="not-prose my-3 overflow-hidden rounded-xl border border-border">
			<div className="flex items-center justify-between bg-secondary/60 py-1 pr-1 pl-4 text-muted-foreground text-xs">
				<span className="truncate">{language || 'Plain text'}</span>
				<IconButton
					title={status}
					aria-label={status}
					onClick={async () => {
						try {
							await navigator.clipboard.writeText(source);
							setStatus('Copied');
						} catch {
							setStatus('Copy failed');
						}
					}}
				>
					{status === 'Copied' ? <Check /> : status === 'Copy failed' ? <CircleAlert /> : <Copy />}
				</IconButton>
			</div>
			<pre className="max-h-96 overflow-auto py-3 font-mono text-xs leading-5">
				<code className={`block min-w-max ${diff ? '' : 'px-4'}`}>
					{diff ? <Diff source={source} /> : <Syntax source={source} language={language} />}
				</code>
			</pre>
		</div>
	);
});

const components: Components = {
	pre: ({ node, children }) => {
		const code = node?.children[0];
		if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
		const language =
			/language-([^\s,]+)/.exec(String(code.properties.className))?.[1]?.toLowerCase() ?? '';
		const source = code.children
			.map((c) => (c.type === 'text' ? c.value : ''))
			.join('')
			.replace(/\n$/, '');
		return <CodeBlock source={source} language={language} />;
	},
	img: ({ alt }) => <span>{alt}</span>,
	a: ({ href, children }) =>
		href && /^https?:\/\//i.test(href) ? (
			<a
				href={href}
				title={href}
				onClick={(event) => {
					event.preventDefault();
					void openExternally(href);
				}}
			>
				{children}
			</a>
		) : (
			<span>{children}</span>
		),
	input: ({ checked }) => <span>{checked ? '[x] ' : '[ ] '}</span>,
};
export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
	return (
		<Markdown components={components} remarkPlugins={plugins} skipHtml>
			{text}
		</Markdown>
	);
});
