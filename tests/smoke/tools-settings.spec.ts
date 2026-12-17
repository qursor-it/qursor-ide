import { expect, test } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge, openProjects } from './fixtures';

test('@smoke tools save disabled by default and project choices override them', async ({
	page,
}) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/?settings=tools');
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	await button('Add MCP server').click();
	await page.getByLabel('Name', { exact: true }).fill('docs-local');
	await page.getByLabel('Command', { exact: true }).fill('example');
	const args = page.getByLabel('Arguments (JSON array)');
	await args.fill('[false]');
	await button('Save MCP server').click();
	await expect(page.getByRole('alert')).toContainText('JSON array');
	await args.fill('["--help"]');
	await button('Save MCP server').click();
	await expect(page.getByRole('switch', { name: 'Enable docs-local' })).not.toBeChecked();
	await button('Edit').click();
	await expect(args).toHaveValue('["--help"]');
	await page.getByRole('combobox', { name: 'Transport' }).click();
	await page.getByRole('option', { name: 'Remote URL (HTTP)' }).click();
	const url = page.getByLabel('Server URL');
	await url.fill('http://example.org/mcp');
	await button('Save MCP server').click();
	await expect(page.getByRole('alert')).toContainText('HTTPS');
	await url.fill('https://example.org/mcp');
	await button('Save MCP server').click();
	await expect(page.getByText('https://example.org/mcp', { exact: false })).toBeVisible();
	await button('Add skill').click();
	await page.getByLabel('Name', { exact: true }).fill('brief');
	await page.getByLabel('Description', { exact: true }).fill('Summarize');
	await page.getByLabel('Instructions', { exact: true }).fill('List key points.');
	await page.getByRole('switch', { name: 'Enable by default' }).click();
	await button('Save skill').click();
	await expect(page.getByRole('switch', { name: 'Enable brief' })).toBeChecked();
	await button('Close settings').click();
	await openProjects(page);
	await button('Tools for foo').click();
	await page.getByRole('menuitem', { name: 'Tools', exact: true }).click();
	const server = page.getByRole('combobox', { name: 'docs-local project setting' });
	await expect(server).toHaveText('Inherit (Off)');
	await server.click();
	await page.getByRole('option', { name: 'On', exact: true }).click();
	await expect(server).toHaveText('On');
	await expect(page.getByRole('combobox', { name: 'brief project setting' })).toHaveText(
		'Inherit (On)',
	);
	await button('Manage tools').click();
	await expect(page.getByRole('switch', { name: 'Enable docs-local' })).not.toBeChecked();
	await page
		.getByRole('listitem')
		.filter({ hasText: 'docs-local' })
		.getByRole('button', { name: 'Remove' })
		.click();
	await page
		.getByRole('dialog', { name: 'Remove docs-local?' })
		.getByRole('button', { name: 'Remove' })
		.click();
	await expect(page.getByText('No MCP servers configured.')).toBeVisible();
});
