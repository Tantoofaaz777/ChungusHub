import { expect, test } from 'bun:test';
import { isKokoroVoice, voiceLanguage } from '../shared/edge-speech';
import { kokoroSpeech, kokoroVoices } from './kokoro-speech';

test('Kokoro voices keep only supported languages and speech uses the OpenAI-style route', async () => {
	let sent: unknown;
	const kokoro = Bun.serve({ port: 0, async fetch(req) {
		const path = new URL(req.url).pathname;
		if (path === '/v1/audio/voices') return Response.json({ voices: ['af_heart', { id: 'pf_dora' }, 'jf_alpha', 'af_bella+af_sky'] });
		sent = { path, body: await req.json() };
		return new Response('mp3', { headers: { 'content-type': 'audio/mpeg' } });
	} });
	try {
		const base = `http://127.0.0.1:${kokoro.port}/v1/audio/speech`;
		expect(await kokoroVoices(base)).toEqual([
			{ id: 'kokoro:af_heart', name: 'Heart', language: 'en-US' },
			{ id: 'kokoro:pf_dora', name: 'Dora', language: 'pt-BR' }
		]);
		expect((await kokoroSpeech('Oi.', 'kokoro:pf_dora', 1.2, AbortSignal.timeout(5000), base)).ok).toBe(true);
		expect(sent).toEqual({ path: '/v1/audio/speech', body: { model: 'kokoro', input: 'Oi.', voice: 'pf_dora', speed: 1.2, response_format: 'mp3' } });
	} finally { kokoro.stop(true); }
});

test('no address means no Kokoro voices, and a voice ID carries its language', async () => {
	expect(await kokoroVoices('')).toEqual([]);
	expect(voiceLanguage('kokoro:bm_george')).toBe('en-GB');
	expect(isKokoroVoice('kokoro:pf_dora"')).toBe(false);
});
