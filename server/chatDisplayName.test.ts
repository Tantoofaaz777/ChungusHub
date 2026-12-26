import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let db: typeof import('./db').serverDb;

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'chungus-display-name-'));
	process.env.CHUNGUS_DATA_DIR = dir;
	db = (await import('./db')).serverDb;
	db.closeForTests();
});

afterAll(() => {
	db.closeForTests();
	rmSync(dir, { recursive: true, force: true });
});

test('a chat is named after its character, and by its title without one', () => {
	db.insertLibraryEntry({ id: 'card', type: 'character', identity: { name: 'Lila' }, data: { traits: [] }, isFavorite: false, createdAt: 1, updatedAt: 1 } as never);
	const chat = { title: 'A story - branch', createdAt: 1, updatedAt: 1, rootMessageId: null, activeLeafId: null, canonLeafId: null, settings: null, characterVersionId: null };
	db.insertChat({ ...chat, id: 'with', characterId: 'card' } as never);
	db.insertChat({ ...chat, id: 'without', characterId: null } as never);
	expect(db.chatDisplayName('with')).toBe('Lila');
	expect(db.chatDisplayName('without')).toBe('A story - branch');
});
