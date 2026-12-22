import { describe, expect, test } from 'bun:test';
import { COMPOSER_TOOL_IDS, normalizeComposerOrder, reorderVisible } from './composer-tools.ts';

describe('composer tool order', () => {
	test('a saved order keeps its places, drops junk and gains what it lacks', () => {
		expect(normalizeComposerOrder(undefined)).toEqual([...COMPOSER_TOOL_IDS]);
		expect(normalizeComposerOrder(['steering', 'gone', 'steering', 'notes'])).toEqual(
			['steering', 'notes', 'sidePrompts', 'presetControls', 'impersonate', 'spellcheck']);
	});

	test('reordering what is on screen leaves hidden tools where they were', () => {
		expect(reorderVisible([...COMPOSER_TOOL_IDS], ['impersonate', 'sidePrompts', 'presetControls', 'notes'])).toEqual(
			['impersonate', 'sidePrompts', 'presetControls', 'steering', 'notes', 'spellcheck']);
	});
});
