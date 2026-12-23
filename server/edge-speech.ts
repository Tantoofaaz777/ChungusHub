import { EdgeTTS } from '@andresaya/edge-tts';
import {
	isEdgeSpeechVoice, isKokoroVoice, isServerVoice, isSpeechRate, MAX_EDGE_SPEECH_PART, type EdgeSpeechVoice
} from '../shared/edge-speech';
import { KOKORO_URL } from './config.ts';
import { kokoroSpeech, kokoroVoices } from './kokoro-speech';
import { readJsonCapped } from './llm/net';

const CATALOG_TTL_MS = 60 * 60_000;
const MAX_ACTIVE_READS = 4;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BYTES = 24 * 1024;
const THROTTLE_MS = 15_000;
const noStore = { 'cache-control': 'no-store' };
let catalogRequest: Promise<EdgeSpeechVoice[]> | undefined;
let catalogExpires = 0;
let activeReads = 0;
let retryAt = 0;

export async function edgeSpeechVoices(): Promise<Response> {
	if (!catalogRequest || (catalogExpires !== 0 && Date.now() >= catalogExpires)) {
		catalogExpires = 0;
		catalogRequest = new EdgeTTS().getVoices().then(raw => {
			const voices = raw.filter(voice =>
				(voice.Locale === 'en-US' || voice.Locale === 'en-GB') && isEdgeSpeechVoice(voice.ShortName)
			).map((voice): EdgeSpeechVoice => ({
				id: voice.ShortName,
				name: voice.ShortName.slice(6, -6).replace('Multilingual', ' (Multilingual)'),
				language: voice.Locale === 'en-GB' ? 'en-GB' : 'en-US'
			}));
			if (!voices.length) throw new Error('Empty English voice catalog');
			catalogExpires = Date.now() + CATALOG_TTL_MS;
			return voices;
		}).catch(error => {
			catalogRequest = undefined;
			throw error;
		});
	}
	// Either engine can be down without taking the other's voices with it.
	const [edge, kokoro] = await Promise.allSettled([catalogRequest, kokoroVoices()]);
	const voices = [edge, kokoro].flatMap(result => result.status === 'fulfilled' ? result.value : []);
	if (kokoro.status === 'rejected') console.warn('Could not load Kokoro voices:', kokoro.reason);
	if (!voices.length) return speechError('Could not load voices. Try again in a moment.', 502);
	return Response.json({ voices }, { headers: noStore });
}

function speechError(error: string, status: number, headers: Record<string, string> = {}): Response {
	return Response.json({ error }, { status, headers: { ...noStore, ...headers } });
}

export async function synthesizeEdgeSpeech(req: Request): Promise<Response> {
	if (req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
		return speechError('Speech requests require JSON.', 415);
	}
	let body: unknown;
	try {
		body = await readJsonCapped(new Response(req.body), MAX_REQUEST_BYTES, 'Speech request');
	} catch {
		return speechError('Invalid or oversized speech request.', 400);
	}
	const { text, voice, rate } = (body ?? {}) as { text?: unknown; voice?: unknown; rate?: unknown };
	if (typeof text !== 'string' || !text.trim() || text.length > MAX_EDGE_SPEECH_PART ||
		!isServerVoice(voice) || !isSpeechRate(rate)) {
		return speechError('Choose an Edge or Kokoro voice and a valid short passage.', 400);
	}
	if (isKokoroVoice(voice)) return synthesizeKokoroSpeech(req, text, voice, rate);
	if (Date.now() < retryAt || activeReads >= MAX_ACTIVE_READS) {
		return speechError('Edge TTS is busy. Try again in a moment.', 429, {
			'retry-after': String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)))
		});
	}
	activeReads++;
	try {
		const percent = Math.round((rate - 1) * 100);
		const { audio } = await new EdgeTTS().generate(text, voice, {
			rate: `${percent >= 0 ? '+' : ''}${percent}%`,
			timeout: 10_000,
			signal: AbortSignal.any([req.signal, AbortSignal.timeout(15_000)])
		});
		return speechAudio(new Uint8Array(audio));
	} catch (error) {
		if (typeof error === 'object' && error && 'status' in error && error.status === 429) {
			retryAt = Date.now() + THROTTLE_MS;
			return speechError('Edge TTS is temporarily rate limited. Try again in a moment.', 429, {
				'retry-after': String(THROTTLE_MS / 1000)
			});
		}
		return speechError('Could not generate audio with Edge TTS. Try again in a moment.', 502);
	} finally {
		activeReads--;
	}
}

function speechAudio(audio: Uint8Array<ArrayBuffer>): Response {
	if (!audio.length || audio.length > MAX_AUDIO_BYTES) throw new Error('Invalid speech audio');
	return new Response(audio, { headers: {
		...noStore, 'content-type': 'audio/mpeg', 'x-content-type-options': 'nosniff'
	} });
}

async function synthesizeKokoroSpeech(req: Request, text: string, voice: string, rate: number): Promise<Response> {
	if (!KOKORO_URL) return speechError('Kokoro is not set up on this ChungusHub server.', 404);
	if (activeReads >= MAX_ACTIVE_READS) return speechError('Kokoro is busy. Try again in a moment.', 429, { 'retry-after': '1' });
	activeReads++;
	try {
		// A small server with no GPU can take much longer than Edge for the same passage.
		const response = await kokoroSpeech(text, voice, rate, AbortSignal.any([req.signal, AbortSignal.timeout(60_000)]));
		if (!response.ok) throw new Error(`Kokoro answered ${response.status}`);
		return speechAudio(new Uint8Array(await response.arrayBuffer()));
	} catch (error) {
		console.warn('Kokoro synthesis failed:', error);
		return speechError('Could not generate audio with Kokoro. Check that it is running.', 502);
	} finally {
		activeReads--;
	}
}
