/**
 * Presets no longer carry a cover picture. A preset saved before that still names one, and
 * its folder of pictures may still be on disk: the stale path is dropped when the preset is
 * read, and the folder is removed at boot.
 *
 * Runs in a child process with its own data dir, because config binds PRESETS_DIR and
 * IMAGES_ROOT at import time and another suite may already have bound them elsewhere.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let files: typeof import('./files');
let config: typeof import('./config');

if (process.env.CHUNGUS_PRESET_COVER_CHILD !== '1') {
	test('preset cover retirement runs against an isolated data dir', async () => {
		const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
			env: { ...process.env, CHUNGUS_PRESET_COVER_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe'
		});
		const [status, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
		if (status !== 0) throw new Error(stderr + stdout);
		expect(status).toBe(0);
	});
} else {
	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), 'chungus-preset-cover-'));
		process.env.CHUNGUS_DATA_DIR = root;
		config = await import('./config');
		files = await import('./files');
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	test('a stored cover path is dropped when the preset is read', () => {
		mkdirSync(config.PRESETS_DIR, { recursive: true });
		writeFileSync(join(config.PRESETS_DIR, 'old.json'), JSON.stringify({
			name: 'Old', items: [], meta: { author: 'me', cover: 'images/presets/x.png' }
		}));
		writeFileSync(join(config.PRESETS_DIR, 'only-cover.json'), JSON.stringify({
			name: 'Only cover', items: [], meta: { cover: 'images/presets/y.png' }
		}));
		const presets = files.listPresets() as { id: string; meta?: Record<string, unknown> }[];
		expect(presets.find((p) => p.id === 'old')?.meta).toEqual({ author: 'me' });
		expect(presets.find((p) => p.id === 'only-cover')?.meta).toBeUndefined();
	});

	test('bundled defaults seed without a cover', () => {
		files.ensureDefaultPresets();
		const seeded = (files.listPresets() as { id: string; meta?: Record<string, unknown> }[])
			.filter((p) => existsSync(join(config.DEFAULT_PRESETS_DIR, `${p.id}.json`)));
		expect(seeded.length).toBeGreaterThan(0);
		for (const preset of seeded) expect(preset.meta && 'cover' in preset.meta).toBeFalsy();
		expect(existsSync(join(config.IMAGES_ROOT, 'presets'))).toBe(false);
	});

	test('the retired cover folder is removed whole', () => {
		const dir = join(config.IMAGES_ROOT, 'presets');
		mkdirSync(join(dir, 'thumbnails'), { recursive: true });
		writeFileSync(join(dir, 'a.png'), 'IMAGE');
		writeFileSync(join(dir, 'thumbnails', 'a.webp'), 'THUMB');
		files.removeRetiredPresetCovers();
		expect(existsSync(dir)).toBe(false);
		expect(readdirSync(config.IMAGES_ROOT)).not.toContain('presets');
		files.removeRetiredPresetCovers(); // nothing left to remove is not an error
	});
}
