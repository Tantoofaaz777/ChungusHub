/**
 * Preset files on disk: one damaged file must not take the list with it, and a save must
 * never leave half a document behind.
 *
 * Runs in a child process with its own data dir, because config binds PRESETS_DIR at import
 * time and another suite may already have bound it elsewhere.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let files: typeof import('./files');
let config: typeof import('./config');

if (process.env.CHUNGUS_PRESET_FILES_CHILD !== '1') {
	test('preset files run against an isolated data dir', async () => {
		const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
			env: { ...process.env, CHUNGUS_PRESET_FILES_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe'
		});
		const [status, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
		if (status !== 0) throw new Error(stderr + stdout);
		expect(status).toBe(0);
	});
} else {
	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), 'chungus-preset-files-'));
		process.env.CHUNGUS_DATA_DIR = root;
		config = await import('./config');
		files = await import('./files');
		mkdirSync(config.PRESETS_DIR, { recursive: true });
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test('a truncated preset is skipped and the others still list', () => {
		files.savePreset('good', { name: 'Good' });
		writeFileSync(join(config.PRESETS_DIR, 'torn.json'), '{"name": "Tor');
		writeFileSync(join(config.PRESETS_DIR, 'array.json'), '[]');
		const ids = (files.listPresets() as { id: string }[]).map((p) => p.id);
		expect(ids).toContain('good');
		expect(ids).not.toContain('torn');
		expect(ids).not.toContain('array');
		// Left where it is, so it can be repaired by hand.
		expect(readFileSync(join(config.PRESETS_DIR, 'torn.json'), 'utf8')).toBe('{"name": "Tor');
	});

	test('saving replaces the file whole and leaves no temp file', () => {
		files.savePreset('swap', { name: 'First' });
		files.savePreset('swap', { name: 'Second' });
		expect(JSON.parse(readFileSync(join(config.PRESETS_DIR, 'swap.json'), 'utf8')).name).toBe('Second');
		expect(readdirSync(config.PRESETS_DIR).filter((n) => n.endsWith('.tmp'))).toEqual([]);
	});

	test('boot removes a temp file a crashed save left behind', () => {
		const stale = join(config.PRESETS_DIR, 'swap.json.dead.tmp');
		writeFileSync(stale, '{');
		files.retirePresetIdentity();
		expect(existsSync(stale)).toBe(false);
		expect(existsSync(join(config.PRESETS_DIR, 'swap.json'))).toBe(true);
	});
}
