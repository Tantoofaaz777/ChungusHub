/**
 * The chats panel's message search runs on a trigram full-text index (migration 59) instead
 * of a LIKE over every message. The contract is that nothing a reader can see changes: the
 * index is only a faster way to narrow, and it must narrow to exactly what the LIKE did.
 *
 * So this file holds the index to the scan it replaced (`scanSearch` below is the previous
 * implementation, kept verbatim in shape), across the query shapes that differ between the
 * two (short terms, folded letters, GLOB's own wildcards), and across every way a message's
 * text changes underneath it.
 *
 * Same env dance as chatList.test.ts: CHUNGUS_DATA_DIR pinned to a throwaway dir before the
 * first db call, so nothing here can touch real user-data.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';

let dataDir: string;
let serverDb: any;
let dbModule: any;

beforeAll(async () => {
	dataDir = mkdtempSync(join(tmpdir(), 'chungus-msgsearch-'));
	process.env.CHUNGUS_DATA_DIR = dataDir;
	dbModule = await import('./db');
	serverDb = dbModule.serverDb;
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

let clock = 1_700_000_000_000;
const raw = () => (serverDb as any).db as Database;

function modernChat(title: string, turns: string[]): string {
	const chatId = crypto.randomUUID();
	serverDb.insertChat({ id: chatId, title, createdAt: clock, updatedAt: clock, rootMessageId: null, activeLeafId: null,
		settings: null, conversationVersion: 2 });
	turns.forEach((content, i) => append(chatId, content, i % 2 === 0 ? 'user' : 'assistant'));
	return chatId;
}

function append(chatId: string, content: string, role = 'user'): string {
	const context = serverDb.getConversationPlacement(chatId, 'append');
	const id = crypto.randomUUID();
	serverDb.appendConversationTurn({ id, chatId, content, role, parentId: context.expectedLeafId, createdAt: (clock += 1000) }, context);
	return id;
}

/** The previous implementation's narrowing and decision, against the same database. Every
 *  modern chat's turns are on its path, which is all this file writes. */
function scanSearch(query: string): Record<string, { hits: number; snippet: string }> {
	const fold = (value: string) => {
		let out = value;
		for (const [from, to] of [['İ', 'i'], ['I', 'i'], ['ı', 'i'], ['Ç', 'ç'], ['Ğ', 'ğ'], ['Ö', 'ö'], ['Ş', 'ş'], ['Ü', 'ü']]) out = out.split(from).join(to);
		return out.replace(/[A-Z]/g, (c) => c.toLowerCase());
	};
	const terms = query.trim().split(/\s+/).filter(Boolean).map(fold);
	if (!terms.length) return {};
	const needle = terms.reduce((a, b) => (b.length > a.length ? b : a));
	const rows = raw().query(
		`SELECT id, chat_id, content, created_at FROM messages WHERE ${dbModule.foldSearchSql('content')} LIKE ? ESCAPE '\\' ORDER BY created_at ASC`
	).all(`%${needle.replace(/([\\%_])/g, '\\$1')}%`) as { chat_id: string; content: string }[];
	const out: Record<string, { hits: number; snippet: string }> = {};
	for (const row of rows) {
		const hay = fold(row.content);
		if (!terms.every((t) => hay.includes(t))) continue;
		const entry = (out[row.chat_id] ??= { hits: 0, snippet: '' });
		entry.hits += 1;
		entry.snippet = hay.indexOf(terms[0]) >= 0 ? String(hay.indexOf(terms[0])) : '';
	}
	return out;
}

/** Hits per chat only: the snippet is cut by the same helper either way. */
const hitsOf = (result: Record<string, { hits: number }>) =>
	Object.fromEntries(Object.entries(result).map(([chat, { hits }]) => [chat, hits]).sort());

describe('the search index answers exactly what the scan did', () => {
	const queries = [
		'lighthouse', 'LIGHTHOUSE', 'keeper sighs', 'sighs keeper', 'KAPI', 'kapı', 'şeker', 'ŞEKER', 'çok güzel',
		'a', 'ok', 'lo', 'ok lighthouse', 'star*', '*', 'what?', '[brackets]', '50%', 'snake_case', 'back\\slash',
		'"quoted"', 'it\'s', 'café', 'naïve', '🙂🙂🙂', 'nothing-matches-this', 'the', '   spaced    out   '
	];

	test('for every query shape, on the same rows', () => {
		modernChat('Lighthouse', ['The lighthouse keeper sighs.', 'Lighthouse lamps burn all night, ok?']);
		modernChat('Turkish', ['KAPI kapalı, çok güzel bir gün.', 'Şeker mi? ŞEKER!', 'İstanbul ve ıslak sokaklar.']);
		modernChat('Symbols', ['A star* falls. What? [brackets] stay. 50% done. snake_case and back\\slash.',
			'"quoted" words, it\'s fine. café naïve 🙂🙂🙂 the end.']);
		modernChat('Short', ['a', 'ok', 'lo and behold']);
		for (const query of queries) expect({ query, hits: hitsOf(serverDb.searchChatMessages(query)) })
			.toEqual({ query, hits: hitsOf(scanSearch(query)) });
	});

	test('terms of three or more characters are served by the index, not a scan', () => {
		const plan = raw().query(`EXPLAIN QUERY PLAN SELECT m.id FROM messages_fts f JOIN messages m ON m.rowid = f.rowid WHERE f.body GLOB ?`)
			.all('*abc*').map((r: any) => r.detail).join(' | ');
		expect(plan).toContain('VIRTUAL TABLE INDEX');
		expect(plan).not.toContain('SCAN m');
	});
});

describe('the index follows the text underneath it', () => {
	test('new turns, edits, version switches and deletes', () => {
		const chatId = modernChat('Moving text', ['Opening line about marmalade.']);
		const reply = append(chatId, 'A reply about quinces.', 'assistant');
		expect(serverDb.searchChatMessages('quinces')[chatId]?.hits).toBe(1);

		// Edit: the old words leave the index, the new ones arrive.
		const turn = (serverDb.getMessagesByChat(chatId) as any[]).find((m) => m.id === reply);
		serverDb.updateMessageVariantContent({ chatId, messageId: reply, variantId: turn.selectedVariantId,
			expectedRevision: turn.revision, content: 'A reply about persimmons.' });
		expect(serverDb.searchChatMessages('quinces')[chatId]).toBeUndefined();
		expect(serverDb.searchChatMessages('persimmons')[chatId]?.hits).toBe(1);

		// Delete: gone from the results.
		serverDb.deleteMessageAndDescendants(reply);
		expect(serverDb.searchChatMessages('persimmons')[chatId]).toBeUndefined();
		expect(serverDb.searchChatMessages('marmalade')[chatId]?.hits).toBe(1);

		// A chat deleted whole takes its turns out of the index with it.
		serverDb.deleteChat(chatId);
		expect(serverDb.searchChatMessages('marmalade')[chatId]).toBeUndefined();
	});

	test('switching the shown version re-indexes the turn', () => {
		const chatId = crypto.randomUUID();
		serverDb.insertChat({ id: chatId, title: 'Greetings', createdAt: clock, updatedAt: clock, rootMessageId: null,
			activeLeafId: null, settings: null, conversationVersion: 2 });
		const opening = serverDb.seedConversationGreetings(chatId, ['Greeting about walruses.', 'Greeting about narwhals.']);
		const turn = (serverDb.getMessagesByChat(chatId) as any[])[0];
		const shown = turn.variants.find((v: any) => v.id === turn.selectedVariantId).content as string;
		const other = turn.variants.find((v: any) => v.id !== turn.selectedVariantId);
		const [shownWord, otherWord] = shown.includes('walruses') ? ['walruses', 'narwhals'] : ['narwhals', 'walruses'];
		expect(serverDb.searchChatMessages(shownWord)[chatId]?.hits).toBe(1);
		expect(serverDb.searchChatMessages(otherWord)[chatId]).toBeUndefined();

		serverDb.selectMessageVariant({ chatId, messageId: opening, variantId: other.id, expectedRevision: turn.revision });
		expect(serverDb.searchChatMessages(otherWord)[chatId]?.hits).toBe(1);
		expect(serverDb.searchChatMessages(shownWord)[chatId]).toBeUndefined();
	});

	test('a rebuild restores an index that lost its entries', () => {
		const chatId = modernChat('Rebuilt', ['Words about albatrosses.']);
		raw().exec("INSERT INTO messages_fts(messages_fts) VALUES ('delete-all')");
		expect(serverDb.searchChatMessages('albatrosses')[chatId]).toBeUndefined();
		serverDb.rebuildSearchIndex();
		expect(serverDb.searchChatMessages('albatrosses')[chatId]?.hits).toBe(1);
	});

	test('the index passes its own integrity check after all of the above', () => {
		expect(() => raw().exec("INSERT INTO messages_fts(messages_fts, rank) VALUES ('integrity-check', 1)")).not.toThrow();
	});
});

describe('migration 59', () => {
	test('indexes the messages already there and leaves them untouched', () => {
		const old = new Database(':memory:');
		try {
			for (const migration of dbModule.MIGRATIONS_FOR_TESTS.filter((m: any) => m.version < 59)) old.exec(migration.sql);
			old.run("INSERT INTO chats (id, title, created_at, updated_at) VALUES ('c', 'Story', 1, 1)");
			old.run("INSERT INTO messages (id, chat_id, role, content, created_at) VALUES ('m1', 'c', 'user', 'The KAPI creaks open.', 1)");
			old.run("INSERT INTO messages (id, chat_id, role, content, created_at) VALUES ('m2', 'c', 'assistant', 'Nothing to see.', 2)");
			const before = old.query('SELECT * FROM messages ORDER BY id').all();
			old.exec(dbModule.MIGRATIONS_FOR_TESTS.find((m: any) => m.version === 59).sql);
			expect(old.query('SELECT * FROM messages ORDER BY id').all()).toEqual(before);
			const hit = old.query(`SELECT m.id FROM messages_fts f JOIN messages m ON m.rowid = f.rowid WHERE f.body GLOB '*kapi creaks*'`).all();
			expect(hit).toEqual([{ id: 'm1' }]);
		} finally {
			old.close();
		}
	});

	test('froze the same fold the search applies to its terms', () => {
		// If this fails, SEARCH_FOLD changed: the index still holds text folded the old way,
		// so it needs a new migration that recreates the view and triggers and rebuilds.
		expect(dbModule.SEARCH_FOLD_SQL_V59).toBe(dbModule.foldSearchSql('content'));
		const sql = dbModule.MIGRATIONS_FOR_TESTS.find((m: any) => m.version === 59).sql as string;
		expect(sql).toContain(dbModule.foldSearchSql('content'));
		expect(sql).toContain(dbModule.foldSearchSql('NEW.content'));
		expect(sql).toContain(dbModule.foldSearchSql('OLD.content'));
	});
});
