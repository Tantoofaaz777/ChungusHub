import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The real server, because the point is that it wipes while it is running.
const scratch = mkdtempSync(join(tmpdir(), 'chungus-wipe-'));
const data = join(scratch, 'data');
let child: ReturnType<typeof Bun.spawn>;
let origin = '';

beforeAll(async () => {
	child = Bun.spawn([process.execPath, 'server/index.ts'], {
		env: {
			...process.env,
			NODE_ENV: 'production',
			CHUNGUS_PORT: '0',
			CHUNGUS_HOST: '127.0.0.1',
			CHUNGUS_DATA_DIR: data,
			CHUNGUS_BACKUP_DIR: join(scratch, 'backups'),
			CHUNGUS_NO_OPEN: '1'
		},
		stdout: 'pipe',
		stderr: 'inherit'
	});
	const decoder = new TextDecoder();
	let banner = '';
	for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
		banner += decoder.decode(chunk, { stream: true });
		const match = banner.match(/http:\/\/localhost:(\d+)/);
		if (match) {
			origin = `http://127.0.0.1:${match[1]}`;
			fresh = counts();
			return;
		}
	}
	throw new Error(`The server exited before it announced a port:\n${banner}`);
});

afterAll(async () => {
	child.kill();
	await child.exited;
	// Windows releases the child's database handle a moment after the exit.
	for (let attempt = 0; attempt < 10; attempt++) {
		try { rmSync(scratch, { recursive: true, force: true }); return; }
		catch { await Bun.sleep(100); }
	}
	rmSync(scratch, { recursive: true, force: true });
});

const post = (body: unknown) =>
	fetch(`${origin}/api/data/wipe`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin },
		body: JSON.stringify(body)
	});

function read<T>(sql: string): T[] {
	const db = new Database(join(data, 'chungushub.db'), { readonly: true });
	try { return db.query(sql).all() as T[]; } finally { db.close(); }
}

/** Rows per table, search index and settings aside. */
const counts = () =>
	Object.fromEntries(
		read<{ name: string }>(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'messages_fts%' AND name NOT IN ('settings', 'sqlite_sequence')`
		).map(({ name }) => [name, read<{ n: number }>(`SELECT COUNT(*) AS n FROM "${name}"`)[0].n])
	);
let fresh: Record<string, number>;

function seed(): void {
	const db = new Database(join(data, 'chungushub.db'));
	db.exec(`
		PRAGMA foreign_keys = OFF;
		INSERT OR REPLACE INTO settings (key, value) VALUES ('theme', '"x"'), ('backupSettings', '{}');
		DELETE FROM character_library;
	`);
	db.close();
	writeFileSync(join(data, 'images', 'mine.png'), 'x');
}

const settingKeys = () => read<{ key: string }>('SELECT key FROM settings').map((row) => row.key);
const characters = () => read<{ n: number }>('SELECT COUNT(*) AS n FROM character_library')[0].n;
const snapshots = async () => ((await (await fetch(`${origin}/api/backups`)).json()) as { snapshots: unknown[] }).snapshots.length;

describe('delete all data', () => {
	test('refuses a request that does not say what it is', async () => {
		seed();
		expect((await post({})).status).toBe(400);
		expect(existsSync(join(data, 'images', 'mine.png'))).toBe(true);
	});

	test('returns the library to a fresh install and keeps the backup made first', async () => {
		seed();
		const response = await post({ confirm: 'delete-all-data', backupFirst: true, deleteBackups: false });
		expect(response.status).toBe(200);
		expect(existsSync(join(data, 'images', 'mine.png'))).toBe(false);
		expect(settingKeys()).not.toContain('theme');
		expect(settingKeys()).toContain('backupSettings');
		expect(characters()).toBeGreaterThan(0);
		expect(counts()).toEqual(fresh);
		expect(await snapshots()).toBe(1);
		const config = (await (await fetch(`${origin}/api/config`)).json()) as { dataEpoch: number };
		expect(config.dataEpoch).toBeGreaterThan(0);
	});

	test('removes the backups only when asked to', async () => {
		seed();
		expect((await post({ confirm: 'delete-all-data', deleteBackups: true })).status).toBe(200);
		expect(await snapshots()).toBe(0);
		expect(settingKeys()).not.toContain('backupSettings');
	});
});
