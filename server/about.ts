/**
 * What Settings → About states about this install. It lives here rather than in the browser
 * because the size of the data dir is a disk read only this process can do.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, IMAGES_ROOT, IS_COMPILED } from './config';
import { APP_VERSION } from './version';

export interface InstallInfo {
	/** 'dev' from source, the baked number in a portable build (server/version.ts). */
	version: string;
	build: 'portable' | 'source';
	runtime: string;
	platform: string;
	dataDir: string;
	dataBytes: number;
	/** The share of `dataBytes` that is pictures: what makes a large folder readable. */
	imageBytes: number;
}

const PLATFORM_NAMES: Record<string, string> = {
	darwin: 'macOS',
	win32: 'Windows',
	linux: 'Linux'
};

/**
 * Total bytes under `dir`, walked entry by entry. Nothing is cached and nothing is
 * estimated: the page asks once when it opens, and the number is that moment's truth.
 * A walk that fails takes the whole answer with it rather than reporting a smaller
 * folder than the reader has.
 */
function dirBytes(dir: string): number {
	let total = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) total += dirBytes(path);
		else if (entry.isFile()) total += statSync(path).size;
	}
	return total;
}

export function installInfo(): InstallInfo {
	return {
		version: APP_VERSION,
		build: IS_COMPILED ? 'portable' : 'source',
		runtime: `Bun ${Bun.version}`,
		// An unmapped platform prints its own name rather than a guess: better a reader
		// reports "freebsd" than a row that quietly claims Linux.
		platform: `${PLATFORM_NAMES[process.platform] ?? process.platform} (${process.arch})`,
		dataDir: DATA_DIR,
		dataBytes: dirBytes(DATA_DIR),
		// The folder is minted by the first upload, so its absence is a library with no
		// pictures in it, not a fault.
		imageBytes: existsSync(IMAGES_ROOT) ? dirBytes(IMAGES_ROOT) : 0
	};
}
