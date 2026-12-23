export const MAX_EDGE_SPEECH_PART = 3000;
export const MAX_READ_ALOUD_TEXT = 80_000;
export const DEFAULT_EDGE_SPEECH_VOICE = 'en-US-AriaNeural';
export const EDGE_SPEECH_VOICES_PATH = '/api/tts/voices';
export const EDGE_SPEECH_AUDIO_PATH = '/api/tts/synthesize';

export interface EdgeSpeechVoice {
	id: string;
	name: string;
	language: 'en-US' | 'en-GB' | 'pt-BR';
}

export interface EdgeSpeechChoice {
	voice: string;
	rate: number;
}

export function isEdgeSpeechVoice(voice: unknown): voice is string {
	return typeof voice === 'string' && /^en-(?:US|GB)-[A-Za-z]{1,64}Neural$/.test(voice);
}

/** Kokoro voice IDs start with the language (a = US, b = UK, p = Brazil) and the gender.
 *  The prefix keeps them apart from Edge IDs wherever a voice is saved or sent. */
export function isKokoroVoice(voice: unknown): voice is `kokoro:${string}` {
	return typeof voice === 'string' && /^kokoro:[abp][fm]_[a-z0-9]{1,32}$/.test(voice);
}

/** A voice the ChungusHub server can synthesize, as opposed to one on the phone. */
export function isServerVoice(voice: unknown): voice is string {
	return isEdgeSpeechVoice(voice) || isKokoroVoice(voice);
}

export function voiceLanguage(voice: string): EdgeSpeechVoice['language'] {
	if (!isKokoroVoice(voice)) return voice.startsWith('en-GB') ? 'en-GB' : 'en-US';
	return ({ a: 'en-US', b: 'en-GB', p: 'pt-BR' } as const)[voice.charAt(7) as 'a' | 'b' | 'p'];
}

export function isSpeechRate(rate: unknown): rate is number {
	return typeof rate === 'number' && rate >= 0.5 && rate <= 2;
}
