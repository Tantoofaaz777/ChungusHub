import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callDbMethod, serverDb } from '../db';
import { complete, fetchAvailableModels, validateCredentials } from './registry';
import { VERTEX_TOKEN_URL } from '../vertex-credentials';

const previousDir = process.env.CHUNGUS_DATA_DIR;
const directory = mkdtempSync(join(tmpdir(), 'chungus-vertex-test-'));
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const json = JSON.stringify({
	type: 'service_account', project_id: 'vertex-test-project', client_email: 'vertex@example.invalid',
	private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), token_uri: VERTEX_TOKEN_URL
});

beforeAll(() => {
	serverDb.closeForTests();
	process.env.CHUNGUS_DATA_DIR = directory;
});
afterAll(() => {
	serverDb.closeForTests();
	if (previousDir === undefined) delete process.env.CHUNGUS_DATA_DIR;
	else process.env.CHUNGUS_DATA_DIR = previousDir;
	rmSync(directory, { recursive: true, force: true });
});

test('Vertex settings expose metadata only and preserve the region and tier during key replacement and copying', () => {
	expect(serverDb.getVertexConnection('unconfigured')).toEqual({ location: 'global', serviceTier: 'standard', projectId: null });
	expect(callDbMethod('setVertexConnection', ['original', { location: 'europe-west4' }]))
		.toEqual({ location: 'europe-west4', serviceTier: 'standard', projectId: null });
	const status = { location: 'europe-west4', serviceTier: 'standard', projectId: 'vertex-test-project' };
	expect(callDbMethod('setVertexConnection', ['original', { serviceAccountJson: json }])).toEqual(status);
	expect(callDbMethod('getVertexConnection', ['original'])).toEqual(status);
	expect(callDbMethod('getConnectionCredentials', ['original'])).toEqual({ provider: 'vertexai', apiKey: '', baseUrl: null });
	expect(() => callDbMethod('vertexCredential', ['original'])).toThrow('Unknown db method');
	expect(() => callDbMethod('setConnectionCredentials', ['original', 'vertexai', json])).toThrow('service account upload');
	const sealed = serverDb.vertexCredential('original').sealed;
	expect(sealed).toStartWith('v1.');
	expect(sealed).not.toContain('PRIVATE KEY');
	expect(() => serverDb.setVertexConnection('original', { location: 'unknown-region' })).toThrow('supported Vertex region');
	expect(() => serverDb.setVertexConnection('original', { serviceTier: 'priority' })).toThrow('Choose Standard or Flex');
	expect(() => serverDb.setVertexConnection('original', { serviceTier: 'flex' })).toThrow('requires the global region');
	expect(() => serverDb.setVertexConnection('original', {
		serviceAccountJson: JSON.stringify({ ...JSON.parse(json), token_uri: 'https://example.invalid/token' })
	})).toThrow('Google service account key');
	expect(serverDb.vertexCredential('original').sealed).toBe(sealed);
	serverDb.copyConnectionCredentials('original', 'copy');
	const flexStatus = { ...status, location: 'global', serviceTier: 'flex' };
	expect(serverDb.setVertexConnection('original', { location: 'global', serviceTier: 'flex' })).toEqual(flexStatus);
	expect(() => serverDb.setVertexConnection('original', { location: 'europe-west4' })).toThrow('requires the global region');
	expect(serverDb.setVertexConnection('original', { serviceAccountJson: json })).toEqual(flexStatus);
	serverDb.copyConnectionCredentials('original', 'flex-copy');
	serverDb.deleteConnectionCredentials('original');
	expect(serverDb.getVertexConnection('copy')).toEqual(status);
	expect(serverDb.getVertexConnection('flex-copy')).toEqual(flexStatus);
});

test('Vertex uses Google OAuth and merges Custom Body into regional and global completion requests', async () => {
	serverDb.setVertexConnection('generation', { location: 'europe-west4', serviceAccountJson: json });
	const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
	let refreshes = 0;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		if (url === VERTEX_TOKEN_URL) {
			refreshes++;
			expect(init?.redirect).toBe('error');
			const [header, claim, signature] = new URLSearchParams(String(init?.body)).get('assertion')!.split('.');
			expect(JSON.parse(Buffer.from(claim, 'base64url').toString())).toMatchObject({
				iss: 'vertex@example.invalid', aud: VERTEX_TOKEN_URL, scope: 'https://www.googleapis.com/auth/cloud-platform'
			});
			expect(verify('RSA-SHA256', Buffer.from(`${header}.${claim}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
			return Response.json({ access_token: `test-token-${refreshes}`, expires_in: 3600 });
		}
		const body = JSON.parse(String(init?.body));
		calls.push({ url, auth: new Headers(init?.headers).get('authorization'), body });
		if (url.endsWith(':generateContent')) return Response.json({ candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] });
		if (!body.stream) return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
		return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
			headers: { 'Content-Type': 'text/event-stream' }
		});
	});
	try {
		const model = 'gemini-3.5-flash';
		const extra = { response_format: { type: 'json_object' }, extra_body: { google: { thinking_config: { include_thoughts: true } } } };
		const options = { model, messages: [{ role: 'user' as const, content: 'Hi' }], customBody: extra };
		let tokens = '';
		const [tested, streamed] = await Promise.all([
			validateCredentials('generation', 'vertexai', model),
			complete('generation', 'vertexai', { ...options, onToken: token => { tokens += token; } })
		]);
		expect(tested).toBe(true);
		expect(streamed.content).toBe('OK');
		expect(tokens).toBe('OK');
		expect(refreshes).toBe(1);
		expect(calls.find(call => call.body.stream)?.body).toMatchObject({ model: `google/${model}`, stream: true, ...extra });
		expect(calls.every(call => call.auth === 'Bearer test-token-1')).toBe(true);
		expect(calls.find(call => call.body.stream)?.url).toBe('https://europe-west4-aiplatform.googleapis.com/v1/projects/vertex-test-project/locations/europe-west4/endpoints/openapi/chat/completions');
		serverDb.setVertexConnection('generation', { location: 'global', serviceAccountJson: json });
		expect((await complete('generation', 'vertexai', { ...options, model: `google/${model}` })).content).toBe('OK');
		expect(refreshes).toBe(2);
		expect(calls.at(-1)).toMatchObject({
			url: 'https://aiplatform.googleapis.com/v1/projects/vertex-test-project/locations/global/endpoints/openapi/chat/completions',
			auth: 'Bearer test-token-2', body: { model: `google/${model}`, stream: false, ...extra }
		});
	} finally { network.mockRestore(); }
});

test('Vertex sends native thinking settings and separates Gemini thought summaries from the reply in both modes', async () => {
	const id = 'native-generation';
	serverDb.setVertexConnection(id, { location: 'global', serviceAccountJson: json });
	const requests: { url: string; body: Record<string, unknown> }[] = [];
	const parts = [{ text: 'Scene plan. ', thought: true }, { text: 'Opening line.' }];
	const metadata = { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 6, cachedContentTokenCount: 4, totalTokenCount: 18 };
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		if (url === VERTEX_TOKEN_URL) return Response.json({ access_token: 'native-token', expires_in: 3600 });
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer native-token');
		requests.push({ url, body: JSON.parse(String(init?.body)) });
		if (url.endsWith(':generateContent')) return Response.json({ candidates: [{ content: { parts }, finishReason: 'STOP' }], usageMetadata: metadata });
		const frames = [
			{ candidates: [{ content: { parts: [parts[0]] } }] },
			{ candidates: [{ content: { parts: [parts[1]] }, finishReason: 'STOP' }] },
			{ usageMetadata: metadata }
		];
		return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
	});
	try {
		const messages = [{ role: 'system' as const, content: 'Write a scene.' }, { role: 'user' as const, content: 'Begin now.' }];
		const modern = { extra_body: { google: { thinking_config: { thinking_level: 'high', include_thoughts: true }, thought_tag_marker: 'think' } } };
		const legacy = { extra_body: { generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } } } };
		let shownThinking = '', shownReply = '';
		const streamed = await complete(id, 'vertexai', {
			model: 'gemini-4-argon', messages, customBody: modern, params: { max_tokens: 6144, top_p: 0.8 },
			onToken: token => { shownReply += token; }, onThinkingToken: token => { shownThinking += token; }
		});
		const full = await complete(id, 'vertexai', { model: 'google/gemini-3.5-flash', messages, customBody: legacy });
		for (const result of [streamed, full]) expect(result).toMatchObject({
			content: 'Opening line.', thinking: 'Scene plan.', finishReason: 'stop',
			usage: { promptTokens: 10, completionTokens: 8, totalTokens: 18, cachedTokens: 4 }
		});
		expect(shownThinking).toBe('Scene plan. ');
		expect(shownReply).toBe('Opening line.');
		expect(requests[0]).toEqual({
			url: 'https://aiplatform.googleapis.com/v1/projects/vertex-test-project/locations/global/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse',
			body: { contents: [{ role: 'user', parts: [{ text: 'Begin now.' }] }], systemInstruction: { parts: [{ text: 'Write a scene.' }] },
				generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true }, maxOutputTokens: 6144, topP: 0.8 } }
		});
		expect(requests[1].body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } });
		await complete(id, 'vertexai', { model: 'gemini-2.5-pro', messages });
		expect(requests[2].body.generationConfig).toEqual({ thinkingConfig: { includeThoughts: true } });
		await complete(id, 'vertexai', { model: 'gemini-4-argon', messages, customBody: { reasoning_effort: 'high' } });
		expect(requests[3].body.generationConfig).toEqual({ thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } });
	} finally { network.mockRestore(); }
});

test('Vertex Flex uses shared Flex headers for generation and tests without retrying on Standard', async () => {
	const id = 'flex-generation';
	serverDb.setVertexConnection(id, { serviceTier: 'flex', serviceAccountJson: json });
	const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
	let trafficType = 'ON_DEMAND_FLEX';
	let unavailable = false;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = String(input);
		if (url === VERTEX_TOKEN_URL) return Response.json({ access_token: 'flex-token', expires_in: 3600 });
		requests.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
		if (unavailable) return Response.json({ error: { message: 'Capacity unavailable' } }, { status: 429 });
		const payload = { candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }], usageMetadata: { trafficType } };
		return url.includes(':streamGenerateContent')
			? new Response(`data: ${JSON.stringify(payload)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
			: Response.json(payload);
	});
	try {
		const model = 'google/gemini-3.8-flash';
		const options = { model, messages: [{ role: 'user' as const, content: 'Hi' }] };
		await expect(complete(id, 'vertexai', { ...options, model: 'gemini-4-argon' })).rejects.toThrow('supports Flex');
		await expect(complete(id, 'vertexai', { ...options, customBody: { response_format: { type: 'json_object' } } }))
			.rejects.toThrow('Custom Body compatible');
		expect(network).not.toHaveBeenCalled();

		expect(await validateCredentials(id, 'vertexai', model)).toBe(true);
		let reply = '';
		const tiers: Record<string, string> = {};
		const customBody = { extra_body: { generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } } };
		const streamed = await complete(id, 'vertexai', {
			...options, customBody, onToken: token => { reply += token; },
			onServiceTier: (source, tier) => { tiers[source] = tier; }
		});
		expect(streamed.finishReason).toBe('stop');
		expect(reply).toBe('OK');
		expect(tiers).toEqual({ requested: 'flex', reported: 'ON_DEMAND_FLEX' });
		expect(requests[1].body.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } });

		trafficType = 'ON_DEMAND';
		await expect(validateCredentials(id, 'vertexai', model)).rejects.toThrow('reported ON_DEMAND for this Flex request');
		unavailable = true;
		await expect(complete(id, 'vertexai', options)).rejects.toThrow('429: Capacity unavailable');
		expect(requests).toHaveLength(4);
		for (const [index, request] of requests.entries()) {
			const method = index === 1 ? 'streamGenerateContent?alt=sse' : 'generateContent';
			expect(request.url).toBe(`https://aiplatform.googleapis.com/v1/projects/vertex-test-project/locations/global/publishers/google/models/gemini-3.8-flash:${method}`);
			expect(request.headers.get('X-Vertex-AI-LLM-Request-Type')).toBe('shared');
			expect(request.headers.get('X-Vertex-AI-LLM-Shared-Request-Type')).toBe('flex');
		}

		serverDb.setVertexConnection(id, { serviceTier: 'standard' });
		unavailable = false;
		expect((await complete(id, 'vertexai', options)).finishReason).toBe('stop');
		expect(requests[4].headers.has('X-Vertex-AI-LLM-Shared-Request-Type')).toBe(false);
	} finally { network.mockRestore(); }
});

test('Vertex lists Gemini chat models from every catalog page using the saved location and OAuth token', async () => {
	const id = 'catalog';
	await expect(fetchAvailableModels(id, 'vertexai')).rejects.toThrow('Upload a Vertex AI service account JSON');
	serverDb.setVertexConnection(id, { location: 'global', serviceAccountJson: json });
	const catalogRequests: string[] = [];
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = new URL(String(input));
		if (url.href === VERTEX_TOKEN_URL) return Response.json({ access_token: 'catalog-token', expires_in: 3600 });
		catalogRequests.push(url.href);
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer catalog-token');
		expect(init?.redirect).toBe('error');
		expect(url.pathname).toBe('/v1beta1/publishers/google/models');
		if (url.hostname !== 'aiplatform.googleapis.com') return Response.json({}, { status: 403 });
		const pageToken = url.searchParams.get('pageToken');
		if (pageToken) {
			expect(pageToken).toBe('page+2=');
			return Response.json({ publisherModels: [
				{ name: 'publishers/google/models/gemini-3.5-flash@001' },
				{ name: 'publishers/google/models/gemini-3.1-pro-preview' }
			] });
		}
		return Response.json({ publisherModels: [
			{ name: 'publishers/google/models/gemini-3.5-flash' },
			{ name: 'publishers/google/models/gemini-embedding-001' },
			{ name: 'publishers/google/models/gemini-2.5-flash-preview-tts' },
			{ name: 'publishers/google/models/gemini-live-2.5-flash-native-audio' },
			{ name: 'publishers/google/models/gemma-4' },
			null
		], nextPageToken: 'page+2=' });
	});
	try {
		expect(await fetchAvailableModels(id, 'vertexai')).toEqual([
			{ id: 'gemini-3.5-flash' }, { id: 'gemini-3.1-pro-preview' }
		]);
		expect(catalogRequests).toHaveLength(2);
		serverDb.setVertexConnection(id, { location: 'europe-west4' });
		await expect(fetchAvailableModels(id, 'vertexai')).rejects.toThrow('model catalog (403)');
		expect(new URL(catalogRequests.at(-1)!).host).toBe('europe-west4-aiplatform.googleapis.com');
	} finally { network.mockRestore(); }
});
