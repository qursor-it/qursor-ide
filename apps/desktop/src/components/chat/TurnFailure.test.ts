import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TurnFailure } from './TurnFailure';

function render(error: string, disabled = false) {
	const onRetry = vi.fn();
	const onSwitch = vi.fn();
	const html = renderToStaticMarkup(
		createElement(TurnFailure, { error, disabled, onRetry, onSwitch }),
	);
	expect(onRetry).not.toHaveBeenCalled();
	expect(onSwitch).not.toHaveBeenCalled();
	return html;
}

describe('TurnFailure', () => {
	it.each([
		['HTTP 429: insufficient_quota', 'remaining credits'],
		['HTTP 429', 'rate limit'],
		['rate_limit_exceeded', 'rate limit'],
		['Codex requires login', 'Sign in'],
		['No response for 90 seconds. Turn stopped.', 'partial changes'],
		['Turn timed out after 10 minutes.', 'partial changes'],
		['Unknown provider error', 'Review your draft'],
	])('retains the original error and offers guidance for %s', (error, hint) => {
		const html = render(error);
		expect(html).toContain('role="alert"');
		expect(html).toContain(error);
		expect(html).toContain(hint);
		expect(html).toContain('>Retry<');
		expect(html).toContain('>Switch agent<');
	});

	it('disables both recovery actions while busy', () => {
		expect(render('Offline', true).match(/ disabled=""/g)).toHaveLength(2);
		expect(render('Offline')).not.toContain(' disabled=""');
	});
});
