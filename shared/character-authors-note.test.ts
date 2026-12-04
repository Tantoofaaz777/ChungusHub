import { expect, test } from 'bun:test';
import { normalizeCharacterAuthorsNote, resolveAuthorsNote } from './character-authors-note';

test('legacy and malformed state normalizes without enabling a private note', () => {
	for (const raw of [undefined, null, '', [], { text: 4, enabled: 'yes', position: 'unknown' }]) {
		expect(normalizeCharacterAuthorsNote(raw)).toEqual({ text: '', enabled: false, position: 'replace' });
		expect(resolveAuthorsNote('Chat.', raw)).toBe('Chat.');
	}
});

test('disabled notes preserve chat notes; each enabled combination preserves authored text', () => {
	const note = { text: 'Character {{user}}.', enabled: true, position: 'replace' };
	expect(resolveAuthorsNote('Chat.', { ...note, enabled: false })).toBe('Chat.');
	expect(resolveAuthorsNote('Chat.', note)).toBe(note.text);
	expect(resolveAuthorsNote('Chat.', { ...note, position: 'before' })).toBe(`${note.text}\nChat.`);
	expect(resolveAuthorsNote('Chat.', { ...note, position: 'after' })).toBe(`Chat.\n${note.text}`);
});

test('empty or comment-only notes preserve replacement and avoid dangling separators', () => {
	for (const text of ['', '   ', '{{//isso}}', '\r\n {{//isso}} {{//edit later}}']) {
		expect(resolveAuthorsNote(text, undefined)).toBe('');
		expect(resolveAuthorsNote('Chat.', { text, enabled: true, position: 'replace' })).toBe('');
		for (const position of ['before', 'after']) {
			expect(resolveAuthorsNote('Chat.', { text, enabled: true, position })).toBe('Chat.');
			expect(resolveAuthorsNote(text, { text: 'Character.', enabled: true, position })).toBe('Character.');
		}
	}
});

test('slash comments leave the saved note and deliberate whitespace intact', () => {
	const text = 'First{{//inline}} line.\r\n\r\n  {{// \r\nPrivate {{char}} text.\r\n}}  \r\nNext line.';
	const note = { text, enabled: true, position: 'replace' };
	expect(resolveAuthorsNote('', note)).toBe('First line.\r\n\r\nNext line.');
	expect(normalizeCharacterAuthorsNote(note).text).toBe(text);
});
