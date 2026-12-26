/**
 * The read-aloud rules and voice options live in Android's own storage, which a server backup
 * never sees. A copy is kept in the database, so it travels inside every backup, and whatever
 * the database holds is put back on the phone when the app opens.
 */
import type { AndroidSpeechChoice, AndroidSpeechSettings } from './android-client.ts';
import type { SpeechRule } from '../utils/speech-rules';

export interface SpeechBackup {
	rules?: SpeechRule[];
	settings?: AndroidSpeechChoice;
}

export interface SpeechPhone {
	readingRules?(): Promise<SpeechRule[]>;
	saveReadingRules?(rules: SpeechRule[]): Promise<void>;
	readingSettings?(): Promise<AndroidSpeechSettings>;
	saveReadingSettings?(settings: AndroidSpeechChoice): Promise<AndroidSpeechChoice>;
}

export interface SpeechBackupStore {
	read(): Promise<SpeechBackup>;
	write(value: SpeechBackup): Promise<void>;
	/** The voice options this phone last agreed with the database on. Asking the phone for them
	 *  starts the speech engine, so it is only done when the database says something else. */
	seen(): string | null;
	remember(value: string): void;
}

const ruleKey = (rules: SpeechRule[]) =>
	JSON.stringify(rules.map((r) => [r.id, r.name ?? '', r.pattern, r.replacement ?? '', r.regex, r.caseSensitive, r.enabled]));

export function pickChoice(s: AndroidSpeechChoice): AndroidSpeechChoice {
	return { engine: s.engine, voice: s.voice, rate: s.rate, mixAudio: s.mixAudio ?? false, highlightSpeech: s.highlightSpeech ?? true };
}

export async function syncSpeechBackup(phone: SpeechPhone, store: SpeechBackupStore): Promise<void> {
	const copy = await store.read();
	let changed = false;

	if (phone.readingRules && phone.saveReadingRules) {
		const local = await phone.readingRules();
		if (!copy.rules) {
			// An empty list is not worth recording: on a shared server it would erase the
			// rules of whichever phone opens next.
			if (local.length) { copy.rules = local; changed = true; }
		} else if (ruleKey(copy.rules) !== ruleKey(local)) {
			await phone.saveReadingRules(copy.rules);
		}
	}

	if (phone.readingSettings && phone.saveReadingSettings) {
		const wanted = copy.settings && JSON.stringify(pickChoice(copy.settings));
		if (wanted && wanted !== store.seen()) {
			const current = await phone.readingSettings();
			const saved = pickChoice(copy.settings!);
			// Voices belong to a phone and engine: keep this phone's own when the saved one is absent.
			const there = saved.engine === current.engine && (!saved.voice || current.voices.some((v) => v.id === saved.voice));
			await phone.saveReadingSettings({ ...saved, engine: current.engine, voice: there ? saved.voice : current.voice });
			store.remember(wanted);
		} else if (!wanted && store.seen() === null) {
			const current = pickChoice(await phone.readingSettings());
			// Untouched defaults are not recorded, for the same reason as an empty rule list.
			if (current.voice || current.rate !== 1 || current.mixAudio || !current.highlightSpeech) {
				copy.settings = current;
				changed = true;
			}
			store.remember(JSON.stringify(current));
		}
	}

	if (changed) await store.write(copy);
}
