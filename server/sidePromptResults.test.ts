import { beforeAll, afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeDatabaseFixture } from './test-fixtures';

let dir: string;
let db: typeof import('./db').serverDb;
let allowed: typeof import('./db').ALLOWED_DB_METHODS;
beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'chungus-side-'));
	process.env.CHUNGUS_DATA_DIR = dir;
	({ serverDb: db, ALLOWED_DB_METHODS: allowed } = await import('./db'));
	db.closeForTests();
});
afterAll(() => { db.closeForTests(); removeDatabaseFixture(dir, 'chungus-side-'); });

function fixture() {
	const chatId = crypto.randomUUID();
	db.insertChat({ id: chatId, title: 'Side test', createdAt: 1, updatedAt: 1, rootMessageId: null, activeLeafId: null });
	const messages: string[] = [];
	for (let i = 0; i < 4; i++) {
		const id = crypto.randomUUID();
		db.insertMessage({ id, chatId, parentId: messages.at(-1) ?? null, role: i % 2 ? 'user' : 'assistant', content: `Turn ${i}`, createdAt: i + 1 });
		messages.push(id);
	}
	db.updateChat({ id: chatId, rootMessageId: messages[0], activeLeafId: messages.at(-1)! });
	const save = (promptId: string, anchor: number, content: string) => db.saveSidePromptResult({
		chatId, promptId, content, anchorId: messages[anchor], anchorVariantId: null, fromTurn: 1, toTurn: anchor + 1
	});
	return { chatId, messages, save };
}

describe('saved side prompt answers', () => {
	test('the bridge reaches them', () => {
		for (const name of ['getSidePromptResults', 'saveSidePromptResult', 'deleteSidePromptResult']) expect(allowed.has(name)).toBe(true);
	});

	test('saving again up to the same turn replaces, an earlier anchor is kept', () => {
		const { chatId, save } = fixture();
		save('p', 1, 'First');
		save('p', 3, 'Second');
		save('p', 3, 'Third');
		expect(db.getSidePromptResults(chatId).map((r) => r.content)).toEqual(['First', 'Third']);
		const [first] = db.getSidePromptResults(chatId);
		db.saveSidePromptResult({ id: first.id, chatId, content: 'Edited' });
		db.deleteSidePromptResult(chatId, db.getSidePromptResults(chatId)[1].id);
		expect(db.getSidePromptResults(chatId).map((r) => r.content)).toEqual(['Edited']);
	});

	test('refuses an empty answer and a turn of another chat', () => {
		const { chatId, save } = fixture();
		const other = fixture();
		expect(() => save('p', 0, '   ')).toThrow();
		expect(() => db.saveSidePromptResult({
			chatId, promptId: 'p', content: 'x', anchorId: other.messages[0], anchorVariantId: null, fromTurn: 1, toTurn: 1
		})).toThrow('no longer exists');
	});

	test('a duplicated chat carries them onto its own turns, and deleting drops them', () => {
		const { chatId, save } = fixture();
		save('p', 3, 'Carried');
		const copyId = db.duplicateChat({ chatId, title: 'Copy', includeMemory: false });
		const [copied] = db.getSidePromptResults(copyId);
		expect(copied.content).toBe('Carried');
		expect(db.getMessagesByChat(copyId).map((m: any) => m.id)).toContain(copied.anchorId);
		db.deleteChat(chatId);
		expect(db.getSidePromptResults(chatId)).toEqual([]);
		expect(db.getSidePromptResults(copyId)).toHaveLength(1);
	});
});
