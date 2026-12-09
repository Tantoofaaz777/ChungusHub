/**
 * The server connection's PRAGMAs, against the real database.
 *
 * Connection settings are per connection and silently fall back to SQLite's defaults, so a
 * refactor of the open path that drops one changes nothing a feature test can see: only
 * speed and the odd SQLITE_BUSY. This pins what `CONNECTION_PRAGMAS` promises.
 *
 * Same env dance as messageRev.test.ts: CHUNGUS_DATA_DIR pinned to a throwaway dir before
 * the first db call, so nothing here can touch real user-data.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dataDir: string;
let serverDb: any;

beforeAll(async () => {
	dataDir = mkdtempSync(join(tmpdir(), 'chungus-pragmas-'));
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

function pragma(name: string): unknown {
	const row = serverDb.db.query(`PRAGMA ${name}`).get() as Record<string, unknown>;
	return Object.values(row)[0];
}

describe('server connection PRAGMAs', () => {
	test('the open connection carries every tuned setting', () => {
		serverDb.open();
		expect(String(pragma('journal_mode')).toLowerCase()).toBe('wal');
		expect(pragma('synchronous')).toBe(1); // NORMAL
		expect(pragma('foreign_keys')).toBe(1);
		expect(pragma('busy_timeout')).toBe(5000);
		expect(pragma('cache_size')).toBe(-32768);
		expect(pragma('temp_store')).toBe(2); // MEMORY
		expect(pragma('mmap_size')).toBe(268435456); // 256 MiB
		expect(pragma('analysis_limit')).toBe(400);
	});

	test('a reopened handle gets them again', () => {
		serverDb.closeForTests();
		serverDb.open();
		expect(pragma('synchronous')).toBe(1);
		expect(pragma('busy_timeout')).toBe(5000);
	});

	test('optimize runs on a live database without throwing', () => {
		expect(() => serverDb.optimize()).not.toThrow();
		expect(() => serverDb.optimize(true)).not.toThrow();
	});
});
