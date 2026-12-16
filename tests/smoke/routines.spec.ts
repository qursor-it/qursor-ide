import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';
test('@smoke retired routine links fall back to sessions', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/#/projects/' + FOO_ID + '?tab=routines&new=true');
	await expect(page.getByTestId('project-tab-sessions')).toBeVisible();
	await expect(page.getByTestId('project-tab-routines')).toHaveCount(0);
	await expect(page.getByTestId('new-routine')).toHaveCount(0);
	await page.getByTestId('open-settings').click();
	await expect(page.getByTestId('settings-nav-appearance')).toBeVisible();
	await expect(page.getByTestId('settings-nav-routines')).toHaveCount(0);
});
