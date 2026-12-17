import { describe, expect, test } from 'bun:test';
import { applyIfBlocks, inspectIfBlocks, toggleStates } from './if-blocks';
import type { PromptControl } from '#lib/types/database.ts';

const toggle = (macro: string, defaultOn = false): PromptControl => ({ id: macro, macro, label: macro, type: 'toggle', defaultOn });
const controls = [toggle('nsfw'), toggle('gore'), { id: 'pov', macro: 'pov', label: 'POV', type: 'text' } as PromptControl];
const run = (text: string, values: Record<string, unknown> = {}) => applyIfBlocks(text, toggleStates(controls, values));

const PAIR = '{{if::{{nsfw}} = 1}}\non\n{{/if}}\n{{if::{{nsfw}} = 0}}\noff\n{{/if}}';

describe('applyIfBlocks', () => {
	test('keeps the block the toggle picks, without leftover lines', () => {
		expect(run(PAIR, { nsfw: true })).toBe('on');
		expect(run(PAIR, { nsfw: false })).toBe('off');
		expect(run(`A\n\n${PAIR}\n\nB`, { nsfw: true })).toBe('A\n\non\n\nB');
		expect(run(`A\n\n{{if::{{nsfw}} = 1}}\nx\n{{/if}}\n\nB`)).toBe('A\n\nB');
	});

	test('reads the control default when the chat stored nothing', () => {
		expect(applyIfBlocks(PAIR, toggleStates([toggle('nsfw', true)], {}))).toBe('on');
	});

	test('supports else, spacing and inline use', () => {
		const text = 'Tone: {{if::{{ nsfw }}=1}}explicit{{else}}tame{{/if}}.';
		expect(run(text, { nsfw: true })).toBe('Tone: explicit.');
		expect(run(text)).toBe('Tone: tame.');
	});

	test('nests: the inner toggle is only read inside a true outer block', () => {
		const text = '{{if::{{nsfw}} = 1}}\nA\n{{if::{{gore}} = 1}}\nB\n{{/if}}\n{{/if}}';
		expect(run(text, { nsfw: true, gore: true })).toBe('A\nB');
		expect(run(text, { nsfw: true })).toBe('A');
		expect(run(text, { gore: true })).toBe('');
	});

	test('leaves what it cannot evaluate literal', () => {
		for (const text of [
			'{{if::{{typo}} = 1}}x{{/if}}',
			'{{if::{{pov}} = 1}}x{{/if}}',
			'{{if::{{nsfw}} = 2}}x{{/if}}',
			'{{if::nsfw}}x{{/if}}',
			'{{if::{{nsfw}} = 1}}x',
			'x{{/if}} {{else}}'
		]) expect(run(text, { nsfw: true })).toBe(text);
		expect(run('{{if::{{nsfw}} = 1}}{{if::{{gore}} = 0}}x{{/if}}')).toBe('{{if::{{nsfw}} = 1}}x');
	});

	test('ignores tags written inside a comment', () => {
		const text = '{{// {{if::{{nsfw}} = 1}} }}kept';
		expect(run(text)).toBe(text);
	});
});

describe('inspectIfBlocks', () => {
	const isToggle = (name: string) => name === 'nsfw';

	test('reports nothing for well-formed blocks and hands back the other text', () => {
		const report = inspectIfBlocks('{{if::{{nsfw}} = 1}}{{user}}{{else}}no{{/if}}', isToggle);
		expect(report).toEqual({ problems: [], rest: '{{user}}no' });
	});

	test('reports unclosed tags and unusable conditions', () => {
		expect(inspectIfBlocks('{{if::{{nsfw}} = 1}}x', isToggle).problems).toEqual(['{{if::{{nsfw}} = 1}}']);
		expect(inspectIfBlocks('{{if::{{gore}} = 1}}x{{/if}}', isToggle).problems).toEqual(['{{if::{{gore}} = 1}}']);
	});
});
