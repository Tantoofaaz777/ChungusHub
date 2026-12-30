import { describe, expect, test } from 'bun:test';
import { createRegexRule } from './regex-rules';
import {
	buildRegexLayout,
	createRegexFolder,
	flattenRegexLayout,
	normalizeRegexFolders,
	parseRegexImport,
	rulesInFolders,
	serializeRegexExport
} from './regex-folders';

const rule = (id: string, enabled = true) => createRegexRule({ id, enabled });
const folder = (id: string, ruleIds: string[], enabled = true) => ({ ...createRegexFolder(id), id, ruleIds, enabled });
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe('regex folders', () => {
	test('a list saved without folders keeps its order', () => {
		const layout = buildRegexLayout({ rules: [rule('a'), rule('b')], folders: [], order: [] });
		expect(ids(layout)).toEqual(['a', 'b']);
	});

	test('rules run in the order the screen shows, folders as blocks', () => {
		const layout = buildRegexLayout({
			rules: [rule('a'), rule('b'), rule('c'), rule('d')],
			folders: [folder('f', ['d', 'b'])],
			order: ['c', 'f', 'a']
		});
		const stored = flattenRegexLayout(layout);
		expect(ids(stored.rules)).toEqual(['c', 'd', 'b', 'a']);
		expect(stored.order).toEqual(['c', 'f', 'a']);
		expect(stored.folders[0].ruleIds).toEqual(['d', 'b']);
	});

	test('nothing is lost to a stale or doubled id', () => {
		const layout = buildRegexLayout({
			rules: [rule('a'), rule('b'), rule('new')],
			folders: [folder('f', ['a', 'gone']), folder('g', ['a'])],
			order: ['b', 'missing']
		});
		expect(ids(flattenRegexLayout(layout).rules).sort()).toEqual(['a', 'b', 'new']);
		expect(ids(layout)).toEqual(['b', 'f', 'g', 'new']);
	});

	test('a switched-off folder stands its rules down without editing them', () => {
		const rules = [rule('a'), rule('b')];
		const run = rulesInFolders(rules, [folder('f', ['a'], false)]);
		expect(run.map((r) => r.enabled)).toEqual([false, true]);
		expect(rules[0].enabled).toBe(true);
		expect(rulesInFolders(rules, [folder('f', ['a'])])).toBe(rules);
	});

	test('an export brings its folders back, under fresh ids', () => {
		const source = {
			rules: [rule('a'), rule('b'), rule('c')],
			folders: [folder('f', ['b', 'c'], false)],
			order: ['f', 'a']
		};
		const file = serializeRegexExport(flattenRegexLayout(buildRegexLayout(source)));
		const back = parseRegexImport(file);
		const [first] = buildRegexLayout(back);
		expect(first.kind).toBe('folder');
		if (first.kind !== 'folder') return;
		expect([first.folder.name, first.folder.enabled, first.rules.length]).toEqual(['f', false, 2]);
		expect(back.rules).toHaveLength(3);
		expect([...ids(back.rules), ...ids(back.folders)].filter((id) => ['a', 'b', 'c', 'f'].includes(id))).toEqual([]);
	});

	test('a file without folders imports as loose rules', () => {
		const back = parseRegexImport(JSON.stringify({ findRegex: '/a/g', replaceString: 'b' }));
		expect([back.rules.length, back.folders.length]).toEqual([1, 0]);
	});

	test('a damaged blob reads as folders that are on, or as none', () => {
		expect(normalizeRegexFolders(undefined)).toEqual([]);
		expect(normalizeRegexFolders([null, { name: 'no id' }, { id: 'x' }])).toEqual([
			{ id: 'x', name: 'Untitled folder', enabled: true, collapsed: false, ruleIds: [] }
		]);
	});
});
