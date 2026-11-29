import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

let dataDir: string;
let serverDb: typeof import('./db').serverDb;
let previousDataDir: string | undefined;
beforeAll(async () => {
	dataDir = mkdtempSync(join(tmpdir(), 'chungus-character-notes-'));
	previousDataDir = process.env.CHUNGUS_DATA_DIR;
	process.env.CHUNGUS_DATA_DIR = dataDir;
	({ serverDb } = await import('./db'));
	serverDb.closeForTests();
});
afterAll(() => {
	serverDb.closeForTests();
	if (previousDataDir === undefined) delete process.env.CHUNGUS_DATA_DIR;
	else process.env.CHUNGUS_DATA_DIR = previousDataDir;
	const target = resolve(dataDir);
	if (!target.startsWith(resolve(tmpdir()) + sep) || !target.split(sep).at(-1)?.startsWith('chungus-character-notes-')) throw new Error('Invalid scratch directory');
	rmSync(target, { recursive: true, force: true });
});
function seed(type = 'character') {
	const entry = { id: crypto.randomUUID(), type, identity: { name: 'Character' },
		data: { traits: { description: 'Original card.' } }, isFavorite: false, createdAt: 1, updatedAt: 1 };
	serverDb.insertLibraryEntry(entry);
	return entry;
}
const note = { text: 'Private shared guidance.', enabled: true, position: 'after' as const };

test('a version note survives reopening the database and stays outside exported card data', () => {
	const entry = seed();
	expect(serverDb.updateCharacterAuthorsNote(entry.id, note)).toEqual(note);
	const [original, fork] = serverDb.forkCharacterVersion(entry.id, 'A variation', null);
	const privateNote = { ...note, text: 'Fork only.', enabled: false, position: 'before' as const };
	expect(serverDb.updateCharacterAuthorsNote(entry.id, privateNote, fork.id)).toEqual(privateNote);
	serverDb.closeForTests();
	expect(serverDb.getLibraryEntry(entry.id)).toMatchObject({ activeVersionId: fork.id, data: entry.data });
	expect(serverDb.getCharacterVersion(original.id)).toMatchObject({ characterAuthorsNote: note, data: entry.data });
	expect(serverDb.getCharacterVersion(fork.id)).toMatchObject({ characterAuthorsNote: privateNote, data: entry.data });
});

test('first fork pins existing chats and later forks copy only the note of the active source version', () => {
	const entry = seed();
	const chat = { id: crypto.randomUUID(), title: 'Existing chat', createdAt: 1, updatedAt: 1,
		rootMessageId: null, activeLeafId: null, settings: null, characterId: entry.id,
		featureState: JSON.stringify({ authorsNote: { text: 'This chat note.' } }) };
	serverDb.insertChat(chat);
	serverDb.updateCharacterAuthorsNote(entry.id, note, null);
	const [original, variant] = serverDb.forkCharacterVersion(entry.id, 'New version', null);
	expect(serverDb.getChat(chat.id)).toMatchObject({ characterVersionId: original.id, featureState: chat.featureState });
	expect(variant.characterAuthorsNote).toEqual(note);
	const alternate = { text: 'Guidance just for this version.', enabled: false, position: 'replace' as const };
	serverDb.updateCharacterAuthorsNote(entry.id, alternate, variant.id);
	const [fork] = serverDb.forkCharacterVersion(entry.id, 'Third version', variant.id);
	expect(fork.characterAuthorsNote).toEqual(alternate);
	serverDb.updateCharacterAuthorsNote(entry.id, { ...alternate, text: '' }, fork.id);
	expect(serverDb.getCharacterVersion(variant.id)).toMatchObject({ characterAuthorsNote: alternate });
	expect(serverDb.getCharacterVersion(original.id)).toMatchObject({ characterAuthorsNote: note });
	expect(() => serverDb.forkCharacterVersion(entry.id, 'Stale request', original.id)).toThrow('editing version changed');
	expect(() => serverDb.updateCharacterAuthorsNote(entry.id, alternate, null)).toThrow('now has versions');
});

test('a stale full card save cannot overwrite or erase a newer private note', () => {
	const entry = seed();
	const stale = serverDb.getLibraryEntry(entry.id) as Record<string, unknown>;
	serverDb.updateCharacterAuthorsNote(entry.id, note);
	serverDb.updateLibraryEntry({ ...stale, data: { traits: { description: 'Edited card.' } } });
	const read = serverDb.getLibraryEntry(entry.id) as Record<string, any>;
	expect(read.characterAuthorsNote).toEqual(note);
	expect(read.data.traits.description).toBe('Edited card.');
	serverDb.updateCharacterAuthorsNote(entry.id, { ...note, text: 'Newest.' });
	serverDb.updateLibraryEntry({ ...read, characterAuthorsNote: { ...note, text: 'Stale.' } });
	expect(serverDb.getLibraryEntry(entry.id)).toMatchObject({ characterAuthorsNote: { ...note, text: 'Newest.' } });
});

test('editing a private note preserves the latest card data and other characters remain independent', () => {
	const entry = seed(), other = seed();
	serverDb.updateLibraryEntry({ ...entry, identity: { name: 'New name' }, data: { traits: { description: 'New content.' } } });
	serverDb.updateCharacterAuthorsNote(entry.id, note);
	expect(serverDb.getLibraryEntry(entry.id)).toMatchObject({ identity: { name: 'New name' }, data: { traits: { description: 'New content.' } }, characterAuthorsNote: note });
	expect(serverDb.getLibraryEntry(other.id)).not.toHaveProperty('characterAuthorsNote');
});

test('a normal card write cannot clobber a version note', () => {
	const entry = seed();
	const [, fork] = serverDb.forkCharacterVersion(entry.id, 'Fork', null);
	const stale = serverDb.getLibraryEntry(entry.id) as Record<string, unknown>;
	serverDb.updateCharacterAuthorsNote(entry.id, note, fork.id);
	const edited = { traits: { description: 'Edited card description' } };
	serverDb.updateLibraryEntry({ ...stale, data: edited });
	expect(serverDb.getCharacterVersion(fork.id)).toMatchObject({ characterAuthorsNote: note, data: edited });
});

test('private-note mutations refuse deleted characters and personas', () => {
	expect(() => serverDb.updateCharacterAuthorsNote('missing', note)).toThrow('character');
	expect(() => serverDb.updateCharacterAuthorsNote(seed('persona').id, note)).toThrow('character');
	const entry = seed(), [, foreign] = serverDb.forkCharacterVersion(seed().id, 'Foreign version', null);
	expect(() => serverDb.updateCharacterAuthorsNote(entry.id, note, foreign.id)).toThrow('character version');
});
