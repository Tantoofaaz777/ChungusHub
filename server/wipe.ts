/**
 * Delete all data: the library goes back to what a fresh install holds, with the server still
 * running. The database keeps its schema and loses its rows, so nothing has to be swapped at
 * the next boot the way a restore does.
 *
 * What stays is what `backup/paths.ts` also leaves out of a snapshot: `security.json`,
 * `allowlist.json` and the settings file are the door to the app, not the content behind it.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureDirs, resolveDataDir } from './config';
import { serverDb } from './db';
import { runBootSweeps } from './boot-sweeps';
import { SNAPSHOT_ENTRIES } from './backup/paths';

/** Kept beside the database and outside snapshots, and useless without its connection. */
const EXTRA_FILES = ['vertex-credentials.key'];

export async function wipeData(keepSettings: readonly string[]): Promise<void> {
	serverDb.eraseAll(keepSettings);
	const dataDir = resolveDataDir();
	const names = [...SNAPSHOT_ENTRIES.filter((entry) => entry.kind !== 'db').map((entry) => entry.name), ...EXTRA_FILES];
	for (const name of names) await rm(join(dataDir, name), { recursive: true, force: true });
	ensureDirs();
	// The same repairs a new install boots through, the example characters among them.
	runBootSweeps();
}
