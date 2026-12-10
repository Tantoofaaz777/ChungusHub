// Times the server's heaviest database reads against a synthetic library built through
// the real schema and migrations, so a change that turns an indexed lookup back into a
// full scan shows up as a number instead of as a slow app months later.
//
//   bun scripts/benchmark-server.ts                  report only
//   bun scripts/benchmark-server.ts --check          also fail when an operation exceeds its budget
//   bun scripts/benchmark-server.ts --chats 400 --turns 400 --keep <dir>
//
// SQLite in Bun is synchronous: while one of these reads runs, the whole server waits,
// including a reply that is streaming. That is why these are worth guarding.
//
// Budgets are ratios, not milliseconds. Each operation is divided by the median of
// REFERENCE, a plain GROUP BY over the messages' chat index measured in the same run, so
// the speed of whichever machine runs this cancels out. Absolute budgets loose enough
// for a shared CI runner turned out to miss real regressions: with this code as it was
// at a1ebdb0 (before the chat-list index and the full-text search), only the search went
// over a millisecond budget, while getChatListStats (4x slower) and the content-group
// memo (150x) passed. Each ratio below sits between what the current code measures and
// what that older code measured at the default size, with room for runner noise.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';

interface Options { chats: number; turns: number; check: boolean; keep: string | null; runs: number }

function parseOptions(argv: string[]): Options {
	const options: Options = { chats: 200, turns: 200, check: false, keep: null, runs: 7 };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--check') options.check = true;
		else if (arg === '--chats' || arg === '--turns' || arg === '--runs') {
			const value = Number(argv[++i]);
			if (!Number.isInteger(value) || value < 1) throw new Error(`${arg} needs a positive integer.`);
			options[arg.slice(2) as 'chats' | 'turns' | 'runs'] = value;
		} else if (arg === '--keep') options.keep = argv[++i] ?? null;
		else throw new Error(`Unknown argument: ${arg}`);
	}
	return options;
}

const options = parseOptions(process.argv.slice(2));
const isDefaultSize = options.chats === 200 && options.turns === 200;
if (options.check && !isDefaultSize) throw new Error('--check budgets are calibrated for the default size only.');

const REFERENCE = 'getMessageCounts';
/** Largest allowed median, as a multiple of REFERENCE's, at the default size.
 * Comments give current code -> code at a1ebdb0, measured on a Windows desktop. */
const MAX_RATIO: Record<string, number> = {
	getLastUserMessageTimes: 3, // 1.4 -> 3.5
	getLastPersonaByChat: 3.5, // 1.7 -> 6.7
	getChatListStats: 25, // 12 -> 53
	'getChatContentGroups (cold)': 60, // 16 -> 11: fingerprinting every chat; no older baseline to beat
	'getChatContentGroups (warm)': 1, // 0.06 -> 10.8
	'getMessagesByChat (longest chat)': 6, // 2 -> 2.3
	'searchChatMessages (rare term)': 5, // 0.8 -> 218
	'searchChatMessages (absent term)': 5, // 0.25 -> 203
};

const dataDir = options.keep ?? mkdtempSync(join(tmpdir(), 'chungus-bench-'));
process.env.CHUNGUS_DATA_DIR = dataDir;
const { serverDb } = await import('../server/db.ts');
// The seed writes rows straight through the connection: going through the app's write
// paths for ~40k messages would take minutes and measure those paths instead.
const db = (serverDb as unknown as { db: Database }).db;

const WORDS = ('the of and a to in is you that it he was for on are as with his they I at be this have from or one had by word but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part').split(' ');
let seed = 1;
const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
const text = (n: number) => Array.from({ length: n }, () => WORDS[(random() * WORDS.length) | 0]).join(' ');

function seedLibrary(): { longestChat: string } {
	const insertChat = db.prepare(`INSERT INTO chats (id, title, created_at, updated_at, settings_json, conversation_version)
		VALUES (?, ?, ?, ?, '{}', 2)`);
	const insertMessage = db.prepare(`INSERT INTO messages (id, chat_id, parent_id, role, content, created_at, persona_id, position)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
	const insertVariant = db.prepare('INSERT INTO message_variants (id, message_id, ordinal, payload_json) VALUES (?, ?, ?, ?)');
	const setPointers = db.prepare('UPDATE chats SET root_message_id = ?, active_leaf_id = ? WHERE id = ?');
	const personas = ['p-ana', 'p-bea', 'p-cid'];
	let longestChat = '', longest = 0;
	db.transaction(() => {
		let clock = 1_700_000_000_000;
		for (let c = 0; c < options.chats; c++) {
			const chatId = `chat-${c}`;
			insertChat.run(chatId, `Chat ${c}`, clock, clock);
			let parent: string | null = null, root: string | null = null;
			const turns = Math.max(2, Math.round(options.turns * (0.25 + random() * 1.5)));
			if (turns > longest) { longest = turns; longestChat = chatId; }
			for (let p = 0; p < turns; p++) {
				const id = `${chatId}-m${p}`;
				const role = p % 2 === 0 ? 'assistant' : 'user';
				// One chat in fifty mentions a rare phrase once, so the rare-term search has hits.
				const rare = p === 3 && c % 50 === 0 ? ' the lighthouse keeper' : '';
				const content = (role === 'assistant' ? text(220 + ((random() * 200) | 0)) : text(40 + ((random() * 60) | 0))) + rare;
				insertMessage.run(id, chatId, parent, role, content, clock += 60_000, role === 'user' ? personas[c % 3] : null, p);
				if (role === 'assistant' && random() < 0.2) {
					insertVariant.run(`${id}-v1`, id, 1, JSON.stringify({ content: text(250), created_at: clock }));
				}
				root ??= id;
				parent = id;
			}
			setPointers.run(root, parent, chatId);
		}
	})();
	// Bun only lets go of a connection once its statements are finalized; a live one here
	// keeps this first handle (and on Windows, the file) open after closeForTests.
	for (const statement of [insertChat, insertMessage, insertVariant, setPointers]) statement.finalize();
	return { longestChat };
}

function median(run: () => unknown, runs: number): number {
	run(); // warm the statement cache and the page cache
	const times: number[] = [];
	for (let i = 0; i < runs; i++) {
		const start = performance.now();
		run();
		times.push(performance.now() - start);
	}
	return times.sort((a, b) => a - b)[runs >> 1];
}

const results: Record<string, number> = {};
try {
	const seedStart = performance.now();
	const { longestChat } = seedLibrary();
	const seedMs = performance.now() - seedStart;
	const counts = db.query('SELECT (SELECT COUNT(*) FROM chats) AS chats, (SELECT COUNT(*) FROM messages) AS messages, (SELECT COUNT(*) FROM message_variants) AS variants').get() as Record<string, number>;
	const { bytes } = db.query('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()').get() as { bytes: number };
	console.log(`Library: ${counts.chats} chats, ${counts.messages} messages, ${counts.variants} message versions, ${(bytes / 1e6).toFixed(0)} MB; seeded in ${(seedMs / 1000).toFixed(1)} s.`);

	// Reopen so the open below runs the real boot path (pragmas, migration check, optimize).
	serverDb.closeForTests();
	const start = performance.now();
	serverDb.open();
	results['open (schema + migrations)'] = performance.now() - start;

	results.getMessageCounts = median(() => serverDb.getMessageCounts(), options.runs);
	results.getLastUserMessageTimes = median(() => serverDb.getLastUserMessageTimes(), options.runs);
	results.getLastPersonaByChat = median(() => serverDb.getLastPersonaByChat(), options.runs);
	results.getChatListStats = median(() => serverDb.getChatListStats(), options.runs);
	// The first call after boot fingerprints every chat; later calls reuse that per chat
	// until its messages_rev moves. Both costs are real: one is paid once per boot.
	const memo = (serverDb as unknown as { contentMemo?: Map<string, unknown> }).contentMemo;
	results['getChatContentGroups (cold)'] = median(() => { memo?.clear(); serverDb.getChatContentGroups(); }, options.runs);
	results['getChatContentGroups (warm)'] = median(() => serverDb.getChatContentGroups(), options.runs);
	results['getMessagesByChat (longest chat)'] = median(() => serverDb.getMessagesByChat(longestChat), options.runs);
	const rareHits = Object.keys(serverDb.searchChatMessages('lighthouse keeper')).length;
	if (rareHits === 0) throw new Error('The rare-term search found nothing; the benchmark would be timing an empty path.');
	results['searchChatMessages (rare term)'] = median(() => serverDb.searchChatMessages('lighthouse keeper'), options.runs);
	results['searchChatMessages (absent term)'] = median(() => serverDb.searchChatMessages('zzzqqq'), options.runs);
} finally {
	serverDb.closeForTests();
	if (!options.keep) {
		try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
		catch (error) { console.warn(`Could not remove ${dataDir}:`, error); }
	}
}

const failures: string[] = [];
const reference = results[REFERENCE];
const rows = Object.entries(results).map(([operation, ms]) => {
	const ratio = operation === REFERENCE || !(operation in MAX_RATIO) ? undefined : ms / reference;
	const budget = isDefaultSize ? MAX_RATIO[operation] : undefined;
	if (options.check && ratio !== undefined && budget !== undefined && ratio > budget) {
		failures.push(`${operation}: ${ms.toFixed(1)} ms = ${ratio.toFixed(2)}x ${REFERENCE}, budget ${budget}x`);
	}
	return {
		operation,
		'median ms': Number(ms.toFixed(1)),
		...(ratio !== undefined ? { ratio: Number(ratio.toFixed(2)) } : {}),
		...(budget !== undefined ? { 'max ratio': budget } : {})
	};
});
console.table(rows);
if (failures.length) {
	console.error(`Over budget:\n  ${failures.join('\n  ')}`);
	process.exit(1);
}
