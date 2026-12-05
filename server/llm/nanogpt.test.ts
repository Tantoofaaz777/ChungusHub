import { expect, spyOn, test } from 'bun:test';
import { serverDb } from '../db';
import type { LLMCompletionOptions } from './types';
import { OpenAICompatibleProvider } from './openai-compatible';
import { nanogpt } from './providers/nanogpt';
import { fetchAvailableModels } from './registry';

test('NanoGPT loads effort levels from the detailed catalog without requesting balances or exposing prices', async () => {
	const provider = new OpenAICompatibleProvider(nanogpt);
	provider.configure({ apiKey: 'test-key' });
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		expect(String(input)).toBe('https://nano-gpt.com/api/v1/models?detailed=true');
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-key');
		return Response.json({ data: [
			{ id: 'z-ai/glm-5.4', reasoning_efforts: ['low', 'high', 'max'], pricing: { prompt: 1.4, completion: 4.4 } },
			{ id: 'z-ai/glm-5.4:thinking', reasoning_efforts: ['high', 'max'] },
			{ id: 'openai/example', reasoning_efforts: ['none', 'xhigh', 'max', 'unknown', 'max', null] },
			{ id: 'unreported-model' },
			{ id: 'paused-model', available: false, reasoning_efforts: ['high'] }
		] });
	});
	try {
		expect(await provider.fetchAccountInfo()).toBeNull();
		const models = await provider.fetchAvailableModels();
		expect(models.map(({ id, reasoningEfforts }) => [id, reasoningEfforts])).toEqual([
			['z-ai/glm-5.4', ['low', 'high', 'max']],
			['z-ai/glm-5.4:thinking', ['high', 'max']],
			['openai/example', ['off', 'xhigh', 'max']],
			['unreported-model', undefined]
		]);
		expect(models[0].pricing).toBeUndefined();
		expect(network).toHaveBeenCalledTimes(1);
	} finally { network.mockRestore(); }
});

test('NanoGPT sends Max and Extra high as distinct values and preserves Custom Body overrides', async () => {
	const provider = new OpenAICompatibleProvider(nanogpt);
	provider.configure({ apiKey: 'test-key' });
	const requests: Record<string, unknown>[] = [];
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		expect(String(input)).toBe('https://nano-gpt.com/api/v1/chat/completions');
		requests.push(JSON.parse(String(init?.body)));
		return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
	});
	try {
		const options: LLMCompletionOptions = { model: 'z-ai/glm-5.4', messages: [{ role: 'user', content: 'Hi' }] };
		await provider.complete({ ...options, tuning: { reasoningEffort: 'max' } });
		await provider.complete({ ...options, model: 'openai/example', tuning: { reasoningEffort: 'xhigh', showReasoning: false } });
		await provider.complete({ ...options, tuning: { reasoningEffort: 'off' } });
		await provider.complete(options);
		await provider.complete({ ...options, tuning: { reasoningEffort: 'max' }, customBody: { reasoning_effort: 'high' } });
		expect(requests.map(body => body.reasoning_effort)).toEqual(['max', 'xhigh', 'none', undefined, 'high']);
		expect(requests[1].reasoning).toEqual({ exclude: true });
	} finally { network.mockRestore(); }
});

test('NanoGPT shares catalog requests and refreshes the cache on demand, after expiry or after a key change', async () => {
	const connectionId = crypto.randomUUID();
	let key = 'nano-test-key';
	let now = Date.now();
	let rejectRequest = false;
	const credentials = spyOn(serverDb, 'getConnectionCredentials').mockImplementation(() => ({ apiKey: key, baseUrl: null }));
	const clock = spyOn(Date, 'now').mockImplementation(() => now);
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		expect(String(input)).toBe('https://nano-gpt.com/api/v1/models?detailed=true');
		expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${key}`);
		if (rejectRequest) return Response.json({ error: { message: 'Invalid key' } }, { status: 401 });
		return Response.json({ data: [{ id: 'z-ai/glm-5.4', reasoning_efforts: ['max'] }] });
	});
	const models = (refresh = false) => fetchAvailableModels(connectionId, 'nanogpt', undefined, refresh);
	try {
		const [first, second] = await Promise.all([models(), models()]);
		expect(first[0].reasoningEfforts).toEqual(['max']);
		expect(second).toEqual(first);
		await models();
		expect(network).toHaveBeenCalledTimes(1);

		await models(true);
		expect(network).toHaveBeenCalledTimes(2);
		now += 60 * 60_000 + 1;
		await models();
		expect(network).toHaveBeenCalledTimes(3);

		key = 'replacement-test-key';
		rejectRequest = true;
		await expect(models()).rejects.toThrow('Invalid key');
		rejectRequest = false;
		await models();
		expect(network).toHaveBeenCalledTimes(5);
		await fetchAvailableModels(crypto.randomUUID(), 'nanogpt');
		expect(network).toHaveBeenCalledTimes(6);
	} finally {
		network.mockRestore();
		clock.mockRestore();
		credentials.mockRestore();
	}
});
