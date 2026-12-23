/** Voices from a Kokoro server the owner runs (Kokoro-FastAPI, or anything else that speaks
 *  the same OpenAI-style routes). Its address comes from the process settings only, so no
 *  request can point the server somewhere else. */
import { isKokoroVoice, voiceLanguage, type EdgeSpeechVoice } from '../shared/edge-speech';
import { KOKORO_URL } from './config.ts';
import { readJsonCapped } from './llm/net';

const MAX_CATALOG_BYTES = 256 * 1024;

function endpoint(base: string, path: string): string {
	return `${base.replace(/\/+$/, '').replace(/\/v1(\/audio(\/speech)?)?$/, '')}/v1/audio/${path}`;
}

export async function kokoroVoices(base = KOKORO_URL): Promise<EdgeSpeechVoice[]> {
	if (!base) return [];
	const response = await fetch(endpoint(base, 'voices'), { signal: AbortSignal.timeout(5_000) });
	if (!response.ok) throw new Error(`Kokoro voice list answered ${response.status}`);
	const { voices } = await readJsonCapped(response, MAX_CATALOG_BYTES, 'Kokoro voices') as { voices?: unknown };
	if (!Array.isArray(voices)) throw new Error('Invalid Kokoro voice list');
	// Releases differ: a voice is either its name or an object carrying it as `id`.
	return voices.flatMap((entry): EdgeSpeechVoice[] => {
		const name = typeof entry === 'string' ? entry : (entry as { id?: unknown } | null)?.id;
		const id = `kokoro:${name}`;
		if (typeof name !== 'string' || !isKokoroVoice(id)) return [];
		const label = name.slice(3);
		return [{ id, name: label.charAt(0).toUpperCase() + label.slice(1), language: voiceLanguage(id) }];
	});
}

export function kokoroSpeech(text: string, voice: string, rate: number, signal: AbortSignal, base = KOKORO_URL): Promise<Response> {
	return fetch(endpoint(base, 'speech'), {
		method: 'POST', headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ model: 'kokoro', input: text, voice: voice.slice('kokoro:'.length), speed: rate, response_format: 'mp3' }),
		signal
	});
}
