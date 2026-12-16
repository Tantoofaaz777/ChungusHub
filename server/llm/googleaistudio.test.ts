import { expect, spyOn, test } from 'bun:test';
import * as net from './net';
import { OpenAICompatibleProvider } from './openai-compatible';
import { googleaistudio } from './providers/googleaistudio';
import type { LLMCompletionOptions } from './types';

test('Google AI Studio refreshes the live catalog and returns short model IDs', async () => {
	const provider = new OpenAICompatibleProvider(googleaistudio);
	provider.configure({ apiKey: 'catalog-test-key' });
	let calls = 0;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		expect(String(input)).toBe('https://generativelanguage.googleapis.com/v1beta/openai/models');
		expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer catalog-test-key');
		calls++;
		const data = [{ id: 'models/gemini-3.8-flash' }, { id: 'gemini-3.8-flash' }, { id: 'gemini-4-argon' }];
		if (calls === 2) data.push({ id: 'models/gemini-4-neon' });
		return Response.json({ data });
	});
	try {
		expect(await provider.fetchAvailableModels()).toEqual([{ id: 'gemini-3.8-flash' }, { id: 'gemini-4-argon' }]);
		expect(await provider.fetchAvailableModels()).toContainEqual({ id: 'gemini-4-neon' });
		expect(calls).toBe(2);
	} finally { network.mockRestore(); }
});

test('Google AI Studio honors Flex for both response modes and fails without retrying at Standard', async () => {
	const provider = new OpenAICompatibleProvider(googleaistudio);
	provider.configure({ apiKey: 'inference-test-key' });
	const requests: Record<string, unknown>[] = [];
	let served = 'flex';
	let unavailable = false;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		expect(String(input)).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
		const body = JSON.parse(String(init?.body));
		requests.push(body);
		if (unavailable) return Response.json({ error: { message: 'Flex capacity unavailable' } }, { status: 503 });
		const headers = { 'x-gemini-service-tier': served };
		if (body.stream) {
			const event = { choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] };
			return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { ...headers, 'Content-Type': 'text/event-stream' } });
		}
		return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }, { headers });
	});
	try {
		const standard = { model: 'models/gemini-3.8-flash', messages: [{ role: 'user' as const, content: 'Hi' }] };
		let tiers: Record<string, string> = {};
		const flex: LLMCompletionOptions = {
			...standard, params: { service_tier: 'flex' }, onServiceTier: (source, tier) => { tiers[source] = tier; }
		};
		await expect(provider.complete({ ...flex, model: 'gemini-2.0-flash' })).rejects.toThrow('selected service tier');
		await expect(provider.complete({ ...flex, customBody: { service_tier: 'standard' } })).rejects.toThrow('conflicts with service_tier');
		expect(requests).toHaveLength(0);
		expect(tiers).toEqual({});

		expect((await provider.complete(flex)).content).toBe('OK');
		expect(tiers).toEqual({ requested: 'flex', reported: 'flex' });
		const extra = { extra_body: { google: { thinking_config: { thinking_level: 'high' } } } };
		let streamed = '';
		await provider.complete({ ...flex, model: 'gemini-4-argon', customBody: extra, onToken: token => { streamed += token; } });
		expect(streamed).toBe('OK');
		expect(requests[0]).toMatchObject({ model: 'gemini-3.8-flash', service_tier: 'flex', stream: false });
		expect(requests[1]).toMatchObject({ model: 'gemini-4-argon', service_tier: 'flex', stream: true, ...extra });

		served = 'standard';
		await expect(provider.complete(flex)).rejects.toThrow('reported standard for this Flex request');
		expect(tiers).toEqual({ requested: 'flex', reported: 'standard' });
		unavailable = true;
		tiers = {};
		await expect(provider.complete(flex)).rejects.toThrow('Flex capacity unavailable');
		expect(tiers).toEqual({ requested: 'flex' });
		expect(requests).toHaveLength(4);

		unavailable = false;
		expect((await provider.complete(standard)).content).toBe('OK');
		expect(requests[4]).not.toHaveProperty('service_tier');
	} finally { network.mockRestore(); }
});

test('Google AI Studio retries a 503 only when the connection asks, with the same request and tier', async () => {
	const provider = new OpenAICompatibleProvider(googleaistudio);
	provider.configure({ apiKey: 'retry-test-key' });
	const bodies: string[] = [];
	let refusals = 0;
	let status = 503;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
		bodies.push(String(init?.body));
		if (refusals > 0) {
			refusals--;
			return Response.json({ error: { message: 'The model is overloaded.' } }, { status });
		}
		return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
	});
	// Skips the real pause; the notice test checks its length.
	const sleep = spyOn(net, 'abortableSleep').mockResolvedValue();
	try {
		const base: LLMCompletionOptions = { model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'Hi' }], params: { service_tier: 'flex' } };

		// Off (absent or 0): the first 503 fails, exactly as before.
		refusals = 1;
		await expect(provider.complete(base)).rejects.toThrow('The model is overloaded.');
		refusals = 1;
		await expect(provider.complete({ ...base, tuning: { retryAttempts: 0 } })).rejects.toThrow('The model is overloaded.');
		expect(bodies).toHaveLength(2);

		// On: two refusals then success, and every attempt sent the identical body (same Flex tier).
		bodies.length = 0;
		refusals = 2;
		expect((await provider.complete({ ...base, tuning: { retryAttempts: 2 } })).content).toBe('OK');
		expect(bodies).toHaveLength(3);
		expect(new Set(bodies).size).toBe(1);
		expect(JSON.parse(bodies[0])).toMatchObject({ service_tier: 'flex' });

		// Exhausted: the last refusal is reported along with how many retries were spent.
		bodies.length = 0;
		refusals = 5;
		await expect(provider.complete({ ...base, tuning: { retryAttempts: 2 } })).rejects.toThrow('The model is overloaded. (still failing after 2 retries)');
		expect(bodies).toHaveLength(3);

		// Only the declared status is retried, and the count asked for has no ceiling.
		bodies.length = 0;
		status = 500;
		refusals = 1;
		await expect(provider.complete({ ...base, tuning: { retryAttempts: 3 } })).rejects.toThrow('The model is overloaded.');
		expect(bodies).toHaveLength(1);
		status = 503;
		bodies.length = 0;
		refusals = 100;
		await expect(provider.complete({ ...base, tuning: { retryAttempts: 12 } })).rejects.toThrow('still failing after 12 retries');
		expect(bodies).toHaveLength(13);
	} finally { network.mockRestore(); sleep.mockRestore(); }
});

test('Stop ends a Google AI Studio retry wait at once', async () => {
	const provider = new OpenAICompatibleProvider(googleaistudio);
	provider.configure({ apiKey: 'retry-stop-key' });
	let calls = 0;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async () => {
		calls++;
		return Response.json({ error: { message: 'Overloaded' } }, { status: 503 });
	});
	try {
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 100);
		const startedAt = performance.now();
		const failure = await provider.complete({
			model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'Hi' }],
			tuning: { retryAttempts: 3 }, signal: controller.signal
		}).catch((e: Error) => e);
		expect((failure as Error).name).toBe('AbortError');
		expect(calls).toBe(1);
		expect(performance.now() - startedAt).toBeLessThan(2_000);
	} finally { network.mockRestore(); }
});

test('Google AI Studio reports each retry wait to the caller and ends the notice once a request gets through', async () => {
	const provider = new OpenAICompatibleProvider(googleaistudio);
	provider.configure({ apiKey: 'retry-notice-key' });
	let refusals = 0;
	const network = spyOn(globalThis, 'fetch').mockImplementation(async () => {
		if (refusals > 0) {
			refusals--;
			return Response.json({ error: { message: 'Overloaded' } }, { status: 503, headers: { 'Retry-After': '30' } });
		}
		return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
	});
	const sleep = spyOn(net, 'abortableSleep').mockResolvedValue();
	try {
		const notices: unknown[] = [];
		const reasons: (string | undefined)[] = [];
		let attempts = 0;
		const options: LLMCompletionOptions = {
			model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'Hi' }], tuning: { retryAttempts: 3 },
			onRetry: (notice, reason) => { notices.push(notice); if (notice) reasons.push(reason); },
			onRetryAttempt: () => { attempts++; }
		};
		refusals = 2;
		await provider.complete(options);
		const base = { service: 'Google AI Studio', status: 503, max: 3, delayMs: 3_000 };
		expect(notices).toEqual([{ ...base, attempt: 1 }, { ...base, attempt: 2 }, null]);
		expect(attempts).toBe(2);
		expect(reasons).toHaveLength(2);
		for (const reason of reasons) expect(reason).toContain('Overloaded');

		// A request that never needed a retry says nothing, and one that runs out of retries
		// ends with the error rather than a trailing "over".
		notices.length = 0;
		await provider.complete(options);
		expect(notices).toEqual([]);
		refusals = 9;
		await expect(provider.complete({ ...options, tuning: { retryAttempts: 1 } })).rejects.toThrow('still failing after 1 retry');
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({ attempt: 1, max: 1 });
	} finally { network.mockRestore(); sleep.mockRestore(); }
});
