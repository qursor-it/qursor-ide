import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * The Animations setting (ADR-0160, specs/09-branding.md B6): System / On / Off
 * resolves to `data-motion` on `<html>`, and the Locus mark carries SMIL
 * `<animate>` elements only under full motion, because SMIL ignores CSS.
 */
test.describe('motion setting', () => {
	async function choose(page: import('@playwright/test').Page, id: 'system' | 'on' | 'off') {
		await page.goto('/?settings=appearance');

		await page.getByTestId(`settings-motion-${id}`).click();
		await page.getByTestId('settings-save').click();
	}

	test('@smoke the home mark loops above the wordmark and respects reduced motion', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.goto('/');
		const mark = page.getByRole('main').getByTestId('locus-mark');
		await expect(mark).toBeVisible();
		await expect(mark).toHaveCSS('width', '112px');
		await expect(mark).toHaveCSS('height', '112px');
		await expect(page.getByRole('button', { name: 'Start a chat' })).toBeInViewport();
		await expect(mark.locator('path animate')).toHaveAttribute('repeatCount', 'indefinite');
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(mark).toBeVisible();
		await expect(mark.locator('animate')).toHaveCount(0);
	});

	test('@smoke full by default, and the About mark carries its animation', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=about');
		await expect(page.locator('html')).toHaveAttribute('data-motion', 'full');
		await expect(page.getByTestId('locus-mark').locator('animate')).not.toHaveCount(0);
	});

	test('@smoke Off holds the mark still', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await choose(page, 'off');
		await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
		await page.goto('/?settings=about');
		await expect(page.getByTestId('settings-modal').getByTestId('locus-mark')).toBeVisible();
		await expect(page.locator('header').first().getByTestId('locus-mark')).toBeVisible();
		await expect(page.getByTestId('locus-mark').locator('animate')).toHaveCount(0);
	});

	test('@smoke System follows the OS, and On overrides it', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/?settings=about');
		await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
		await expect(page.getByTestId('locus-mark').locator('animate')).toHaveCount(0);

		await choose(page, 'on');
		await expect(page.locator('html')).toHaveAttribute('data-motion', 'full');
		await page.goto('/?settings=about');
		await expect(page.getByTestId('locus-mark').locator('animate')).not.toHaveCount(0);
	});

	test('@smoke the first-run mark is still when Off', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [] });
		await page.goto('/');
		const mark = page.getByTestId('first-run').getByTestId('locus-mark');
		await expect(mark).toBeVisible();
		await expect(mark.locator('animate')).toHaveCount(3);

		await choose(page, 'off');
		await page.goto('/');
		await expect(mark).toBeVisible();
		await expect(mark.locator('animate')).toHaveCount(0);
	});

	test('@smoke Off ends animations but spinners keep turning', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await choose(page, 'off');
		await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
		const style = await page.evaluate(() => {
			const read = (cls: string) => {
				const el = document.createElement('div');
				el.className = cls;
				document.body.append(el);
				const cs = getComputedStyle(el);
				const out = { name: cs.animationName, count: cs.animationIterationCount };
				el.remove();
				return out;
			};
			return { spin: read('animate-spin'), pulse: read('animate-running-pulse') };
		});
		expect(style.spin).toEqual({ name: 'spin', count: 'infinite' });
		expect(style.pulse.count).toBe('1');
	});
});
