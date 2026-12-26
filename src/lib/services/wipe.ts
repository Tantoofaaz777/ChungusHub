/** Delete all data, then make sure this device brings none of it back. */
import { apiSend } from './transport.ts';
import { isAndroidClient } from './android-client.ts';

let running = false;

/** While true, this page reloads itself when it is done rather than when it sees the new data. */
export const wipeRunning = (): boolean => running;

export async function deleteAllData(options: { backupFirst: boolean; deleteBackups: boolean }): Promise<void> {
	running = true;
	try {
		await apiSend('/api/data/wipe', 'POST', { confirm: 'delete-all-data', ...options });
		await clearDevice();
	} catch (error) {
		running = false;
		throw error;
	}
	window.location.reload();
}

/**
 * What lives on the device rather than in the database. The read-aloud rules matter most: the
 * app copies them into the database at its next start, which would undo the delete.
 */
async function clearDevice(): Promise<void> {
	const phone = isAndroidClient() ? window.ChungusAndroidClient : undefined;
	try {
		await phone?.saveReadingRules?.([]);
		if (phone?.readingSettings && phone.saveReadingSettings) {
			const current = await phone.readingSettings();
			await phone.saveReadingSettings({ engine: current.engine, voice: '', rate: 1, mixAudio: false, highlightSpeech: true });
		}
	} catch (error) {
		console.warn('[wipe] could not reset read aloud on this phone:', error);
	}
	localStorage.clear();
}
