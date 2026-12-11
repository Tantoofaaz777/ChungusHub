/**
 * A damaged JSON column on one chat or one message must cost that field, never the list.
 * `getAllChats` maps every chat in one pass and `getMessagesByChat` every message in one
 * chat, so a throw while reading a single row used to empty the whole chats panel or make
 * a chat impossible to open.
 *
 * Same env dance as chatList.test.ts: CHUNGUS_DATA_DIR is pinned to a throwaway dir before
 * the first db call, so nothing here can write into the real user-data.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dataDir: string;
let serverDb: any;

beforeAll(async () => {
	dataDir = mkdtempSync(join(tmpdir(), 'chungus-corrupt-'));
	process.env.CHUNGUS_DATA_DIR = dataDir;
	({ serverDb } = await import('./db'));
	serverDb.closeForTests();
});

afterAll(() => {
	serverDb.closeForTests();
	try {
		rmSync(dataDir, { recursive: true, force: true });
	} catch {
		/* best effort */
	}
});

function makeChat(title: string, settings: unknown = null): string {
	const id = crypto.randomUUID();
	serverDb.insertChat({
		id, title, createdAt: 1, updatedAt: 1, rootMessageId: null, activeLeafId: null,
		canonLeafId: null, settings, characterId: null, characterVersionId: null
	});
	return id;
}

function addMessage(chatId: string, content: string): string {
	const id = crypto.randomUUID();
	serverDb.insertMessage({
		id, chatId, parentId: null, role: 'assistant', content, personaId: null, branchLabel: null,
		thinking: null, attachments: null, createdAt: 2, editedAt: null, model: null, provider: null,
		tokensPrompt: null, tokensCompletion: null, finishReason: null, generationMs: null, siblingIndex: 0
	});
	return id;
}

describe('a damaged JSON column', () => {
	test('one chat with unreadable settings does not hide the others', () => {
		const good = makeChat('Good', { temperature: 0.7 });
		const bad = makeChat('Bad');
		serverDb.db.run('UPDATE chats SET settings_json = ? WHERE id = ?', ['{"temperature": 0.', bad]);

		const chats = serverDb.getAllChats() as { id: string; settings: unknown }[];
		expect(chats.find((c) => c.id === good)?.settings).toEqual({ temperature: 0.7 });
		const damaged = chats.find((c) => c.id === bad);
		expect(damaged).toBeDefined();
		expect(damaged!.settings).toBeNull();
	});

	test('one message with unreadable attachments or branch label still opens its chat', () => {
		const chat = makeChat('Chat with a bad row');
		const fine = addMessage(chat, 'Fine.');
		const broken = addMessage(chat, 'Broken fields.');
		serverDb.db.run('UPDATE messages SET attachments_json = ?, branch_label = ? WHERE id = ?', ['[{"path":', '{"nam', broken]);

		const messages = serverDb.getMessagesByChat(chat) as { id: string; content: string; attachments: unknown; branchLabel: unknown }[];
		expect(messages.map((m) => m.id).sort()).toEqual([fine, broken].sort());
		const row = messages.find((m) => m.id === broken)!;
		expect(row.content).toBe('Broken fields.');
		expect(row.attachments).toBeNull();
		expect(row.branchLabel).toBeNull();
	});

	test('intact values still come back whole', () => {
		const chat = makeChat('Intact', { temperature: 1 });
		const id = addMessage(chat, 'Has attachments.');
		serverDb.db.run('UPDATE messages SET attachments_json = ?, branch_label = ? WHERE id = ?', [
			JSON.stringify([{ path: 'images/chat/a.png' }]), JSON.stringify({ name: 'Branch' }), id
		]);
		const row = (serverDb.getMessagesByChat(chat) as any[]).find((m) => m.id === id);
		expect(row.attachments).toEqual([{ path: 'images/chat/a.png' }]);
		expect(row.branchLabel).toEqual({ name: 'Branch' });
	});
});
