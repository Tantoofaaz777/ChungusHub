/** `speech-backup.ts` joined to this app's database and the Android bridge. */
import { isAndroidClient, type AndroidSpeechChoice } from './android-client.ts';
import { pickChoice, syncSpeechBackup, type SpeechBackup, type SpeechBackupStore } from './speech-backup.ts';
import { readSetting, registerSettingsReload, writeSetting } from './syncedSetting.ts';
import type { SpeechRule } from '../utils/speech-rules';

const KEY = 'androidSpeech';
const SEEN = 'chungus:android-speech-seen';

const store: SpeechBackupStore = {
	read: () => readSetting<SpeechBackup>(KEY, {}),
	write: (value) => writeSetting(KEY, value),
	seen: () => localStorage.getItem(SEEN),
	remember: (value) => localStorage.setItem(SEEN, value)
};

// One at a time: a save and a reload both rewrite the whole value.
let queue: Promise<void> = Promise.resolve();
function enqueue(job: () => Promise<void>): Promise<void> {
	queue = queue.then(job).catch((error) => console.warn('[speech backup]', error));
	return queue;
}

const sync = () => enqueue(() => syncSpeechBackup(window.ChungusAndroidClient!, store));

export function installSpeechBackup(): () => void {
	if (!isAndroidClient() || !window.ChungusAndroidClient) return () => {};
	void sync();
	return registerSettingsReload(sync);
}

export function backUpSpeechRules(rules: SpeechRule[]): Promise<void> {
	return enqueue(async () => store.write({ ...(await store.read()), rules }));
}

export function backUpSpeechSettings(settings: AndroidSpeechChoice): Promise<void> {
	return enqueue(async () => {
		const choice = pickChoice(settings);
		store.remember(JSON.stringify(choice));
		await store.write({ ...(await store.read()), settings: choice });
	});
}
