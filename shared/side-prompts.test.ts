import { describe, expect, test } from 'bun:test';
import {
	activeSideResults,
	normalizeSidePrompts,
	parseSidePromptArg,
	resolveTurnRange,
	sideMacroValues,
	sidePromptNameError,
	type SidePromptResult
} from './side-prompts';
import { expandMacros, isBuiltinMacro } from '../src/lib/macros';

const result = (patch: Partial<SidePromptResult>): SidePromptResult => ({
	id: 'r', chatId: 'chat', promptId: 'p', content: 'Saved', anchorId: 'm1', anchorVariantId: null,
	fromTurn: 1, toTurn: 1, createdAt: 1, updatedAt: 1, ...patch
});

describe('side prompt names', () => {
	test('one word, unique without regard to case', () => {
		expect(sidePromptNameError('inventário_2')).toBeNull();
		for (const bad of ['', 'two words', 'a}}', 'x'.repeat(41)]) expect(sidePromptNameError(bad)).not.toBeNull();
		expect(sidePromptNameError('Inventory', [{ id: '1', name: 'inventory', prompt: '' }])).not.toBeNull();
	});

	test('a stored library drops entries it cannot name', () => {
		expect(normalizeSidePrompts([
			{ id: '1', name: 'inventory', prompt: 'a' }, { id: '2', name: 'INVENTORY', prompt: 'b' },
			{ id: '3', name: 'bad name', prompt: 'c' }, null
		])).toEqual([{ id: '1', name: 'inventory', prompt: 'a' }]);
	});
});

describe('the /sideprompt argument', () => {
	test('reads a name and an optional range', () => {
		expect(parseSidePromptArg('')).toEqual({ name: '' });
		expect(parseSidePromptArg('inventory')).toEqual({ name: 'inventory' });
		expect(parseSidePromptArg('inventory 0-60')).toEqual({ name: 'inventory', from: 0, to: 60 });
		expect(parseSidePromptArg('inventory 20-')).toEqual({ name: 'inventory', from: 20 });
		expect(parseSidePromptArg('inventory 12')).toEqual({ name: 'inventory', from: 12, to: 12 });
		expect(parseSidePromptArg('inventory last')).toBeNull();
	});

	test('clamps the range to the turns that exist', () => {
		expect(resolveTurnRange(40, 0, 60)).toEqual({ from: 1, to: 40 });
		expect(resolveTurnRange(40, undefined, undefined)).toEqual({ from: 1, to: 40 });
		expect(resolveTurnRange(40, 50, 60)).toBeNull();
		expect(resolveTurnRange(40, 9, 3)).toBeNull();
		expect(resolveTurnRange(0, undefined, undefined)).toBeNull();
	});
});

describe('which saved answer is in force', () => {
	const path = [{ id: 'm1' }, { id: 'm2', selectedVariantId: 'v1' }];

	test('the newest whose anchor is on this path and swipe', () => {
		const results = [
			result({ id: 'old', createdAt: 1 }),
			result({ id: 'new', anchorId: 'm2', anchorVariantId: 'v1', createdAt: 2 }),
			result({ id: 'other-swipe', anchorId: 'm2', anchorVariantId: 'v2', createdAt: 3 }),
			result({ id: 'other-branch', anchorId: 'gone', createdAt: 4 })
		];
		expect(activeSideResults(results, path).get('p')?.id).toBe('new');
		expect(activeSideResults(results, path.slice(0, 1)).get('p')?.id).toBe('old');
		expect(activeSideResults(results, [{ id: 'm1' }, { id: 'm2', selectedVariantId: 'v2' }]).get('p')?.id).toBe('other-swipe');
	});

	test('macros print it by name, empty when there is none', () => {
		const sidePrompts = sideMacroValues([{ id: 'p', name: 'Inventory', prompt: '' }], [result({ content: 'A lamp {{user}}' })], path);
		const context = { resolvedPersona: null, resolvedCharacters: [], chatMessages: [], sidePrompts };
		// Printed once, never re-expanded.
		expect(expandMacros('[{{side::inventory}}|{{side::INVENTORY}}|{{side::nope}}]', context)).toBe('[A lamp {{user}}|A lamp {{user}}|]');
		expect(isBuiltinMacro('side::inventory')).toBe(true);
	});
});
