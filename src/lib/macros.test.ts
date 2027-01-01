/**
 * The clock macros. Run with `bun test`.
 *
 * These replicate SillyTavern's, which read the clock at substitution time, so there is no
 * instant to inject and no exact string to pin. What is worth pinning is the SHAPE: a preset
 * written in SillyTavern says "the current real time is {{time}}, {{weekday}} {{date}}" and
 * expects moment's `LT`, `dddd` and `LL` back. A format that drifts from those is what this
 * catches, along with the off-by-one that `Date`'s 0-based months invite.
 */

import { describe, expect, test } from 'bun:test';

import { expandMacros, expandSelfRefs, extractMacroNames, referencedLorebookOutlets, splitExampleBlocks, substitute } from './macros';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

test('slash comments consume nested macros in both expansion and reference discovery', () => {
	const template = 'Start. {{ // {{user}} {{// {{random:one,two}} }} {{outlet::hidden}} }}End {{char}}.';
	const context = { fallbackNames: { user: 'Player', char: 'Narrator' }, lorebookOutlets: { hidden: 'Secret' } };
	expect(extractMacroNames(template)).toEqual(['char']);
	expect(referencedLorebookOutlets([template])).toEqual(new Set());
	expect(expandMacros(template, context)).toBe('Start. End Narrator.');
	expect(expandSelfRefs(template, 'Narrator', 'Player')).toBe('Start. End Narrator.');
	expect(substitute('{{// {{draft}} hidden }}{{draft}}', { draft: '$& and {{user}}' })).toBe('$& and {{user}}');
	expect(expandMacros('{{memory}}', { memory: 'Recall.{{// omit {{user}}}}' })).toBe('Recall.');
	expect(splitExampleBlocks('<START>Visible.{{//<START> Hidden {{user}}}}<START>Next.')).toEqual(['Visible.', 'Next.']);
});

describe("author's notes macro", () => {
	test('uses chat context and resolves to empty without one', () => {
		expect(expandMacros('{{authorsNote}}', { authorsNote: 'Keep the tension.' })).toBe('Keep the tension.');
		expect(expandMacros('{{authorsNote}}', {})).toBe('');
		expect(expandMacros('{{AUTHORSNOTE}}', { authorsNote: 'Keep the tension.' })).toBe('Keep the tension.');
	});

	test('stored notes remain data rather than executing nested macros', () => {
		expect(expandMacros('{{authorsNote}}', { authorsNote: '{{authorsNote}} {{chatHistory}} $&' }))
			.toBe('{{authorsNote}} {{chatHistory}} $&');
	});
});

const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];

describe('date and time macros', () => {
	test("{{time}} prints moment's LT, e.g. 6:02 PM", () => {
		expect(expandMacros('{{time}}', {})).toMatch(/^\d{1,2}:\d{2} (AM|PM)$/);
	});

	test("{{date}} prints moment's LL, e.g. August 22, 2026", () => {
		const out = expandMacros('{{date}}', {});
		expect(out).toMatch(/^[A-Z][a-z]+ \d{1,2}, \d{4}$/);
		expect(MONTHS).toContain(out.split(' ')[0]);
	});

	test("{{weekday}} prints moment's dddd, e.g. Saturday", () => {
		expect(WEEKDAYS).toContain(expandMacros('{{weekday}}', {}));
	});

	test('the ISO pair is fixed-width and not localised', () => {
		// HH:mm, matching SillyTavern. Seconds are deliberately not part of it.
		expect(expandMacros('{{isotime}}', {})).toMatch(/^\d{2}:\d{2}$/);
		expect(expandMacros('{{isodate}}', {})).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	test('the ISO pair carries real calendar and clock values', () => {
		// `Date` counts months from 0, so a missing +1 prints 2026-00-22 every January and
		// reads as well-formed to the shape check above.
		const [, month, day] = expandMacros('{{isodate}}', {}).split('-').map(Number);
		expect(month).toBeGreaterThanOrEqual(1);
		expect(month).toBeLessThanOrEqual(12);
		expect(day).toBeGreaterThanOrEqual(1);
		expect(day).toBeLessThanOrEqual(31);

		const [hours, minutes] = expandMacros('{{isotime}}', {}).split(':').map(Number);
		expect(hours).toBeLessThanOrEqual(23);
		expect(minutes).toBeLessThanOrEqual(59);
	});

	test('the SillyTavern preset line reads as one string', () => {
		expect(expandMacros('The current real time is {{time}}, {{weekday}} {{date}}', {})).toMatch(
			/^The current real time is \d{1,2}:\d{2} (AM|PM), [A-Z][a-z]+ [A-Z][a-z]+ \d{1,2}, \d{4}$/
		);
	});
});

describe('preset controls inside card fields', () => {
	const context = (traits: Record<string, string>, pov = 'second person') => ({
		resolvedCharacters: [{ name: 'Lila', traits }],
		resolvedPersona: { name: 'Tester' },
		controls: [{ id: '1', macro: 'pov', label: 'POV', type: 'text' as const, defaultValue: '' }],
		customFields: { pov }
	});

	test.each([
		['{{charPrompt}}', 'systemPrompt'],
		['{{charInstruction}}', 'postHistoryInstructions'],
		['{{description}}', 'description'],
		['{{mesExamplesRaw}}', 'exampleDialogue']
	])('%s fills the control the card wrote', (macro, key) => {
		expect(expandMacros(macro, context({ [key]: '{{char}} writes in {{pov}}; {{typo}}.' })))
			.toBe('Lila writes in second person; {{typo}}.');
	});

	test('the whole sheet and the block-formatted examples fill it too', () => {
		const traits = { description: 'Uses {{pov}}.', exampleDialogue: '<START>\n{{char}}: in {{pov}}' };
		for (const macro of ['{{character}}', '{{mesExamples}}']) {
			const expanded = expandMacros(macro, context(traits));
			expect(expanded).toContain('in second person');
			expect(expanded).not.toContain('{{pov}}');
		}
	});

	test('engine macros and side prompts written in a card field resolve too', () => {
		const traits = { systemPrompt: 'Has {{side::inventory}}; {{lastMessage}}; {{chatHistory}} {{typo}}' };
		expect(expandMacros('{{charPrompt}}', {
			...context(traits),
			sidePrompts: { inventory: 'a lamp' },
			chatMessages: [{ id: 'm', role: 'user' as const, content: 'hello' } as never]
		})).toBe('Has a lamp; hello; {{chatHistory}} {{typo}}');
	});

	test('a card field naming itself is filled once', () => {
		expect(expandMacros('{{charPrompt}}', context({ systemPrompt: 'A {{charPrompt}}' }))).toBe('A A {{charPrompt}}');
	});

	test('a control and a card field that name each other stop after one layer', () => {
		expect(expandMacros('{{charPrompt}}', context({ systemPrompt: 'A {{pov}}' }, 'B {{charPrompt}}')))
			.toBe('A B A {{pov}}');
	});
});

test('surname comes from the persona and is never part of {{user}}', () => {
	expect(expandSelfRefs('{{user}} / Mrs. {{ Surname }}', 'Narrator', 'Nina', { surname: ' Reyes ' })).toBe('Nina / Mrs. Reyes');
	expect(expandSelfRefs('Mrs. {{surname}}.', 'Narrator', 'Nina', {})).toBe('Mrs. .');
});
