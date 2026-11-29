import { afterEach, expect, test } from 'bun:test';
import type { AndroidReadingState } from '#lib/services/android-client.ts';

// State-transition tests, as in new-chat-flow.test.ts; reactivity is exercised in the browser.
(globalThis as unknown as { $state: <T>(v: T) => T }).$state = value => value;
const { readAloudStore: reader } = await import('./read-aloud.svelte');
const { edgeSpeechSettings } = await import('./edge-speech-settings.svelte');
const previousWindow = globalThis.window;
afterEach(() => { reader.suspend(); globalThis.window = previousWindow; reader.state = { phase: 'idle' }; reader.busy = false; reader.available = false; });

function client(overrides: Partial<NonNullable<Window['ChungusAndroidClient']>> = {}) {
	globalThis.window = { ChungusAndroidClient: {
		version: 1, settings: async () => {}, back: () => false,
		readAloud: async () => {}, readingState: async () => ({ phase: 'playing' }),
		readingCommand: async () => ({ phase: 'paused' }), ...overrides
	} } as Window & typeof globalThis;
}

test('a chat voice uses the native engine for that reading on supported APKs', async () => {
	const voice = { engine: 'com.example.tts', voice: 'pt-br-voice' };
	const calls: unknown[][] = [];
	const previousVoice = edgeSpeechSettings.voice;
	edgeSpeechSettings.voice = 'en-GB-SoniaNeural';
	try {
		client({
			readingEdgeTts: true,
			readingNativeVoice: true,
			readAloud: async (...args) => { calls.push(args); }
		});
		await reader.start('Olá.', 'Chat', undefined, voice);
		window.ChungusAndroidClient = { ...window.ChungusAndroidClient!, readingNativeVoice: false };
		await reader.start('Olá.', 'Chat', undefined, voice);

		expect(calls[0]).toEqual(['Olá.', 'Chat', undefined, undefined, voice]);
		expect(calls[1]).toEqual(['Olá.', 'Chat', undefined, { voice: 'en-GB-SoniaNeural', rate: 1 }]);
		expect(edgeSpeechSettings.voice).toBe('en-GB-SoniaNeural');
	} finally {
		edgeSpeechSettings.voice = previousVoice;
	}
});

test('highlight follows the exact filtered range and request identity, including repeated sentences', async () => {
 let current: AndroidReadingState = { phase: 'idle' };
 client({ readingHighlights: true,
  readingRules: async () => [{ id: 'skip', pattern: '[skip]', regex: false, caseSensitive: false, enabled: true }],
  readAloud: async (text, _title, requestId) => { current = { phase: 'playing', requestId, highlightSpeech: true, range: { start: text.lastIndexOf('Same'), end: text.length } }; },
  readingState: async () => current });
 const original = 'Same. [skip] Same.';
 await reader.start(original, 'Chat', 'message:chat:message');
 const active = reader.highlight!;
 expect(active.key).toBe('message:chat:message');
 expect(active.offsets[active.start]).toBe(original.lastIndexOf('Same'));
 reader.state = { ...current, phase: 'paused' }; expect(reader.highlight).not.toBeNull();
 reader.state = { ...current, phase: 'preparing' }; expect(reader.highlight).toBeNull();
 reader.state = { ...current, requestId: 'older-reading' }; expect(reader.highlight).toBeNull();
 reader.state = { ...current, highlightSpeech: false }; expect(reader.highlight).toBeNull();
 reader.state = { ...current, range: { start: 0, end: 99999 } }; expect(reader.highlight).toBeNull();
 reader.state = current; reader.available = true;
 await reader.command('stop'); expect(reader.highlight).toBeNull();
});

test('failed preprocessing leaves the existing reading and highlight intact', async () => {
 let current: AndroidReadingState = { phase: 'idle' };
 client({ readingHighlights: true, readingRules: async () => [],
  readAloud: async (text, _title, requestId) => { current = { phase: 'playing', requestId, highlightSpeech: true, range: { start: 0, end: text.length } }; },
  readingState: async () => current });
 await reader.start('Original story.', 'Chat', 'original');
 window.ChungusAndroidClient!.readingRules = async () => { throw Error('Rules unavailable'); };
 const error = await reader.start('New story.', 'Chat', 'new').then(() => null, error => error);
 expect(error?.message).toBe('Rules unavailable'); expect(reader.highlight?.key).toBe('original');
});

test('an old APK cannot expose a partially supported reader', async () => {
	client({ readingCommand: undefined });
	await reader.refresh();
	expect(reader.available).toBe(false);
});

test('a delayed status snapshot cannot overwrite a newer reading request', async () => {
	let resolveOld!: (state: AndroidReadingState) => void;
	let reads = 0;
	client({ readingState: () => ++reads === 1 ? new Promise(resolve => resolveOld = resolve) : Promise.resolve({ phase: 'playing', title: 'New message' }) });
	const oldRefresh = reader.refresh();
	await reader.start('New message.', 'New message');
	resolveOld({ phase: 'paused', title: 'Old message' });
	await oldRefresh;
	expect(reader.state).toEqual({ phase: 'playing', title: 'New message' });
});

test('overlapping transport taps send one command and failures release the controls', async () => {
	let resolve!: (state: AndroidReadingState) => void;
	let commands = 0;
	client({ readingCommand: () => { commands++; return new Promise(done => resolve = done); } });
	reader.available = true;
	const pause = reader.command('pause');
	await reader.command('pause');
	expect(commands).toBe(1);
	resolve({ phase: 'paused', sentence: 2, total: 3 });
	await pause;
	expect(reader.state.phase).toBe('paused');
	client({ readingCommand: async () => { throw new Error('Disconnected'); } });
	await expect(reader.command('play')).rejects.toThrow('Disconnected');
	expect(reader.busy).toBe(false);
});

test('a playback update arriving during a skip is read after the command completes', async () => {
	let current: AndroidReadingState = { phase: 'idle' };
	client({
		readingHighlights: true,
		readAloud: async (_text, _title, requestId) => {
			current = { phase: 'playing', requestId, highlightSpeech: true, range: { start: 0, end: 6 } };
		},
		readingState: async () => current,
		readingCommand: async () => {
			const snapshot: AndroidReadingState = { ...current, phase: 'preparing', range: null };
			current = { ...current, range: { start: 7, end: 14 } };
			await reader.refresh();
			return snapshot;
		}
	});
	await reader.start('First. Second.', 'Story', 'story');
	await reader.command('next');
	expect(reader.highlight?.start).toBe(7);
});


test('native rule-load failures stop playback instead of reading unfiltered text', async () => {
 let starts = 0;
 client({ readingRules: async () => { throw new Error('Could not load rules'); }, readAloud: async () => { starts++; } });
 await expect(reader.start('Private words.', 'Chat')).rejects.toThrow('Could not load rules');
 expect(starts).toBe(0); expect(reader.busy).toBe(false);
});

test('the player sends only filtered text, preserving the title, and refuses empty output', async () => {
 const spoken: string[] = [];
 client({ readingRules: async () => [{ id: 'one', pattern: 'OOC', regex: false, caseSensitive: false, enabled: true }],
  readAloud: async (text, title) => { spoken.push(text); expect(title).toBe('Chat'); } });
 await reader.refresh();
 await reader.start('OOC Hello', 'Chat');
 expect(spoken).toEqual(['Hello']);
 const emptyError = await reader.start('OOC', 'Chat').then(() => null, error => error);
 expect(emptyError?.message).toContain('Nothing remains');
 expect(reader.lastProcessingTiming?.reusedWorker).toBe(true);
 expect(spoken).toEqual(['Hello']); expect(reader.busy).toBe(false);
});
