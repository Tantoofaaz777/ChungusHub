import { describe, expect, test } from 'bun:test';
import { buildSidePromptMessages, NO_PREVIOUS_RESULT } from './sidePromptService.ts';
import type { MacroContext } from '#lib/macros.ts';
import type { Message } from '#lib/types/chat.ts';

const turn = (id: string, content: string) => ({ id, role: 'user', content }) as Message;

const build = (template: string, turns: Message[], previous = '', extra: Partial<MacroContext> = {}) =>
	buildSidePromptMessages({
		template, turns, previous,
		context: {
			resolvedPersona: { name: 'Ana', pronouns: {} },
			resolvedCharacters: [{ name: 'Bob', traits: {} }],
			chatMessages: turns,
			sidePrompts: { foo: 'FOO' },
			...extra
		} as MacroContext
	});

describe('buildSidePromptMessages', () => {
	test('expands macros in the instruction and in the turns sent as the source', () => {
		const turns = [turn('a', 'Hello {{char}}')];
		const [system, user] = build('Hi {{user}} and {{char}}. Last: {{lastMessage}}. Side: {{side::foo}}.', turns);
		expect(system).toEqual({ role: 'system', content: 'Hi Ana and Bob. Last: Hello Bob. Side: FOO.' });
		expect(user).toEqual({ role: 'user', content: 'Hello Bob' });
	});

	test('{{previous}} is the last answer, or a placeholder before there is one', () => {
		const turns = [turn('a', 'x')];
		expect(build('Prev: {{previous}}', turns, '  earlier answer ')[0].content).toBe('Prev: earlier answer');
		expect(build('Prev: {{previous}}', turns)[0].content).toBe(`Prev: ${NO_PREVIOUS_RESULT}`);
	});

	test('leaves an unknown macro as written', () => {
		expect(build('{{unknownThing}}', [turn('a', 'x')])[0].content).toBe('{{unknownThing}}');
	});

	test('drops empty turns and joins the rest with a blank line', () => {
		const turns = [turn('a', 'one'), turn('b', '   '), turn('c', 'two')];
		expect(build('p', turns)[1].content).toBe('one\n\ntwo');
	});
});
