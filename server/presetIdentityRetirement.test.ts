/**
 * Presets no longer carry an identity block (`meta`: author, version, description, the
 * "written against" note and a cover picture). A preset saved before that still has one:
 * it is left out when the preset is read, and boot removes it from the files and deletes
 * the covers' folder.
 *
 * Runs in a child process with its own data dir, because config binds PRESETS_DIR and
 * IMAGES_ROOT at import time and another suite may already have bound them elsewhere.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let files: typeof import('./files');
let config: typeof import('./config');

if (process.env.CHUNGUS_PRESET_IDENTITY_CHILD !== '1') {
	test('preset identity retirement runs against an isolated data dir', async () => {
		const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
			env: { ...process.env, CHUNGUS_PRESET_IDENTITY_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe'
		});
		const [status, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
		if (status !== 0) throw new Error(stderr + stdout);
		expect(status).toBe(0);
	});
} else {
	const old = { name: 'Old', items: [{ role: 'system', content: 'x' }], meta: { author: 'me', cover: 'images/presets/x.png' } };
	const write = (dir: string, id: string, data: unknown) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `${id}.json`), JSON.stringify(data));
	};
	const read = (dir: string, id: string) => JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'));

	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), 'chungus-preset-identity-'));
		process.env.CHUNGUS_DATA_DIR = root;
		config = await import('./config');
		files = await import('./files');
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test('a stored identity block is left out when the preset is read', () => {
		write(config.PRESETS_DIR, 'old', old);
		const preset = (files.listPresets() as Record<string, unknown>[]).find((p) => p.id === 'old');
		expect(preset).toBeDefined();
		expect('meta' in preset!).toBe(false);
		expect(preset!.name).toBe('Old');
	});

	test('boot removes the block from committed and draft files and deletes the covers', () => {
		write(config.PRESETS_DIR, 'old', old);
		write(config.TEMP_PRESETS_DIR, 'old', { ...old, name: 'Draft' });
		write(config.PRESETS_DIR, 'clean', { name: 'Clean', items: [] });
		writeFileSync(join(config.PRESETS_DIR, 'broken.json'), '{');
		const covers = join(config.IMAGES_ROOT, 'presets');
		mkdirSync(join(covers, 'thumbnails'), { recursive: true });
		writeFileSync(join(covers, 'x.png'), 'IMAGE');

		files.retirePresetIdentity();

		expect(read(config.PRESETS_DIR, 'old')).toEqual({ name: 'Old', items: [{ role: 'system', content: 'x' }] });
		expect(read(config.TEMP_PRESETS_DIR, 'old')).toEqual({ name: 'Draft', items: [{ role: 'system', content: 'x' }] });
		expect(read(config.PRESETS_DIR, 'clean')).toEqual({ name: 'Clean', items: [] });
		expect(readFileSync(join(config.PRESETS_DIR, 'broken.json'), 'utf8')).toBe('{');
		expect(existsSync(covers)).toBe(false);
		files.retirePresetIdentity(); // nothing left to retire is not an error
	});
}
