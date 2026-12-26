import { expect, test } from 'bun:test';
import { syncSpeechBackup, type SpeechBackup, type SpeechBackupStore, type SpeechPhone } from './speech-backup.ts';
import type { SpeechRule } from '../utils/speech-rules';
import type { AndroidSpeechSettings } from './android-client.ts';

const rule: SpeechRule = { id: 'a', name: '', pattern: 'x', replacement: '', regex: false, caseSensitive: false, enabled: true };
const defaults = { engine: 'google', voice: '', rate: 1, mixAudio: false, highlightSpeech: true };

function setup(copy: SpeechBackup, rules: SpeechRule[] = [], settings = defaults, voices = ['pt']) {
	const phoneState = { rules, settings, asked: 0 };
	let held = structuredClone(copy);
	let seen: string | null = null;
	const phone: SpeechPhone = {
		readingRules: async () => phoneState.rules,
		saveReadingRules: async (next) => { phoneState.rules = next; },
		readingSettings: async () => {
			phoneState.asked++;
			return { ...phoneState.settings, voices: voices.map((id) => ({ id })) } as unknown as AndroidSpeechSettings;
		},
		saveReadingSettings: async (next) => { phoneState.settings = next as typeof defaults; return next; }
	};
	const store: SpeechBackupStore = {
		read: async () => structuredClone(held),
		write: async (value) => { held = structuredClone(value); },
		seen: () => seen,
		remember: (value) => { seen = value; }
	};
	return { phone, store, phoneState, held: () => held };
}

test('a phone with rules and options records them', async () => {
	const t = setup({}, [rule], { ...defaults, rate: 1.5 });
	await syncSpeechBackup(t.phone, t.store);
	expect(t.held()).toEqual({ rules: [rule], settings: { ...defaults, rate: 1.5 } });
});

test('an untouched phone records nothing and asks the engine once', async () => {
	const t = setup({});
	await syncSpeechBackup(t.phone, t.store);
	await syncSpeechBackup(t.phone, t.store);
	expect(t.held()).toEqual({});
	expect(t.phoneState.asked).toBe(1);
});

test('a restored copy is applied to the phone, then left alone', async () => {
	const t = setup({ rules: [rule], settings: { ...defaults, voice: 'pt', rate: 2 } });
	await syncSpeechBackup(t.phone, t.store);
	await syncSpeechBackup(t.phone, t.store);
	expect(t.phoneState.rules).toEqual([rule]);
	expect(t.phoneState.settings).toEqual({ ...defaults, voice: 'pt', rate: 2 });
	expect(t.phoneState.asked).toBe(1);
});

test("a voice this phone lacks keeps the phone's own", async () => {
	const t = setup({ settings: { ...defaults, voice: 'missing', rate: 2 } }, [], { ...defaults, voice: 'pt' });
	await syncSpeechBackup(t.phone, t.store);
	expect(t.phoneState.settings).toEqual({ ...defaults, voice: 'pt', rate: 2 });
});
