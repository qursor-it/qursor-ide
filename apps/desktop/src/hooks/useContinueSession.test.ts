import type { GitWorktree } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { followsHandoff, worktreeBranch } from './useContinueSession';

const wt = (path: string, branch: string | null, isMain = false): GitWorktree => ({
	path,
	name: isMain ? null : path,
	branch,
	head: null,
	isMain,
	locked: false,
	prunable: false,
	exists: true,
});

describe('worktreeBranch', () => {
	const list = [wt('/repo', 'main', true), wt('/repo/.wt/feat', 'feat/x')];

	it('finds the checkout at the path', () => {
		expect(worktreeBranch(list, '/repo/.wt/feat')).toBe('feat/x');
	});

	it('ignores a trailing separator', () => {
		expect(worktreeBranch(list, '/repo/.wt/feat/')).toBe('feat/x');
	});

	it('compares Windows paths case-insensitively', () => {
		const win = [wt('C:\\repo', 'main', true), wt('C:\\repo\\wt', 'feat/y')];
		expect(worktreeBranch(win, 'c:\\Repo\\WT\\')).toBe('feat/y');
	});

	it('never takes the branch of a checkout around an unlisted path', () => {
		expect(worktreeBranch(list, '/repo/.wt/gone')).toBeNull();
	});
});

describe('followsHandoff', () => {
	it('always follows one the user just chose', () => {
		expect(followsHandoff(false, '#/projects/p', 's1')).toBe(true);
	});

	it('follows a deferred one only from the source', () => {
		expect(followsHandoff(true, '#/projects/p/sessions/s1', 's1')).toBe(true);
		expect(followsHandoff(true, '#/projects/p/sessions/s2', 's1')).toBe(false);
		expect(followsHandoff(true, '#/projects/p', 's1')).toBe(false);
	});
});
