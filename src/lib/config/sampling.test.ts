import { describe, expect, test } from 'bun:test';
import { DEFAULT_GENERATION_SETTINGS, type GenerationSettings, type ModelInfo, type ResolvedParamPolicy } from '#lib/types/llm.ts';
import { buildGenerationParams, supportsSamplingOmissions, buildGenerationTuning, declaredSamplingParams, effortOptions, resolveParamPolicy, resolveReasoningPolicy, selectedReasoningEffort } from './sampling';
import { vertexai } from '../../../server/llm/providers/vertexai';
import { nanogpt } from '../../../server/llm/providers/nanogpt';
import { googleaistudio } from '../../../server/llm/providers/googleaistudio';

describe('optional temperature', () => {
	test('temperature pills preserve the old send preference and control request omission', () => {
		const settings = { ...DEFAULT_GENERATION_SETTINGS, temperature: 0.7, sendTemperature: false };
		const off = declaredSamplingParams(['temperature', 'top_p'], settings);
		expect(off).toEqual(['top_p']);
		expect(buildGenerationParams(settings, undefined, resolveParamPolicy('declared', off), 'test-model', false))
			.not.toHaveProperty('temperature');
		const enabled = { ...settings, sendTemperature: true };
		const on = declaredSamplingParams([], enabled);
		expect(on).toEqual(['temperature']);
		expect(buildGenerationParams(enabled, undefined, resolveParamPolicy('declared', on), 'test-model', false).temperature).toBe(0.7);
	});
	for (const policy of ['base-only', 'reported', ['top_p', 'max_tokens']] as ResolvedParamPolicy[]) {
		test(`omits disabled temperature under ${JSON.stringify(policy)}`, () => {
			const settings = { ...DEFAULT_GENERATION_SETTINGS, temperature: 0.7, sendTemperature: false, topP: 0.9 };
			const params = buildGenerationParams(settings, undefined, policy, 'test-model', false);
			expect(params).not.toHaveProperty('temperature');
			expect(params.max_tokens).toBe(settings.maxTokens);
			if (policy !== 'base-only') expect(params.top_p).toBe(0.9);
			expect(settings.temperature).toBe(0.7);
			expect(buildGenerationParams({ ...settings, sendTemperature: true }, undefined, policy, 'test-model', false).temperature)
				.toBe(0.7);
		});
	}

	test('older settings and explicitly configured zero still send temperature', () => {
		const { sendTemperature: _toggle, ...legacy } = DEFAULT_GENERATION_SETTINGS;
		expect(buildGenerationParams(legacy as GenerationSettings, undefined, 'base-only', 'test-model', false).temperature)
			.toBe(DEFAULT_GENERATION_SETTINGS.temperature);
		expect(buildGenerationParams({ ...DEFAULT_GENERATION_SETTINGS, temperature: 0 }, undefined, 'reported', 'test-model', false).temperature)
			.toBe(0);
	});

	test('enabling temperature still respects reported model capabilities', () => {
		const model = { supportedParameters: ['max_tokens'] } as Parameters<typeof buildGenerationParams>[1];
		expect(buildGenerationParams(DEFAULT_GENERATION_SETTINGS, model, 'reported', 'test-model', false))
			.not.toHaveProperty('temperature');
	});
});

test('Vertex omits disabled sampling fields and restores their saved values when enabled', () => {
	const settings = {
		...DEFAULT_GENERATION_SETTINGS, temperature: 0.7, topP: 0.8,
		frequencyPenalty: 0.6, presencePenalty: 0.4, seed: 42
	};
	const policy = vertexai.paramPolicy!;
	const disabled = ['top_p', 'frequency_penalty', 'presence_penalty', 'seed'];
	const model = 'gemini-3.5-flash';
	expect(buildGenerationParams(settings, undefined, resolveParamPolicy(policy, [], disabled), model, false))
		.toEqual({ max_tokens: settings.maxTokens, temperature: 0.7 });
	expect(buildGenerationParams({ ...settings, sendTemperature: false }, undefined, resolveParamPolicy(policy, [], disabled), model, false))
		.toEqual({ max_tokens: settings.maxTokens });
	expect(buildGenerationParams(settings, undefined, resolveParamPolicy(policy, []), model, false))
		.toEqual({ max_tokens: settings.maxTokens, temperature: 0.7, top_p: 0.8, frequency_penalty: 0.6, presence_penalty: 0.4, seed: 42 });
});

test('Google AI Studio can omit built-in sampling fields and restore their saved values', () => {
	expect(supportsSamplingOmissions('googleaistudio')).toBe(true);
	const settings = {
		...DEFAULT_GENERATION_SETTINGS, temperature: 0.7, topP: 0.8,
		frequencyPenalty: 0.6, presencePenalty: 0.4, seed: 42
	};
	const policy = googleaistudio.paramPolicy!;
	const disabled = Array.isArray(policy) ? policy.filter(key => key !== 'temperature') : [];
	const model = 'gemini-3.8-flash';
	expect(buildGenerationParams({ ...settings, sendTemperature: false }, undefined, resolveParamPolicy(policy, [], disabled), model, true))
		.toEqual({ max_tokens: settings.maxTokens });
	expect(buildGenerationParams(settings, undefined, resolveParamPolicy(policy, [], ['top_p']), model, true))
		.toEqual({ max_tokens: settings.maxTokens, temperature: 0.7, frequency_penalty: 0.6, presence_penalty: 0.4, seed: 42 });
	expect(buildGenerationParams(settings, undefined, resolveParamPolicy(policy, []), model, true))
		.toEqual({ max_tokens: settings.maxTokens, temperature: 0.7, top_p: 0.8, frequency_penalty: 0.6, presence_penalty: 0.4, seed: 42 });
});

test('NanoGPT can omit all built-in sampling fields and restore their saved values', () => {
	const settings = {
		...DEFAULT_GENERATION_SETTINGS, temperature: 0.7, topP: 0.8, topK: 20,
		minP: 0.1, topA: 0.2, repetitionPenalty: 1.2, frequencyPenalty: 0.6, presencePenalty: 0.4, seed: 42
	};
	const policy = nanogpt.paramPolicy!;
	const disabled = Array.isArray(policy) ? policy.filter(key => key !== 'temperature') : [];
	const model = 'z-ai/glm-5.4';
	const params = buildGenerationParams({ ...settings, sendTemperature: false }, undefined,
		resolveParamPolicy(policy, [], disabled), model, false);
	expect(params).toEqual({ max_tokens: settings.maxTokens });
	expect(buildGenerationParams(settings, undefined, resolveParamPolicy(policy, []), model, false)).toEqual({
		max_tokens: settings.maxTokens, temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0.1,
		top_a: 0.2, repetition_penalty: 1.2, frequency_penalty: 0.6, presence_penalty: 0.4, seed: 42
	});
});

test('NanoGPT uses the advertised effort levels in settings and when building a generation', () => {
	const policy = resolveReasoningPolicy(nanogpt.reasoning ?? null, 'none');
	const glmModel: ModelInfo = { id: 'z-ai/glm-5.4', reasoningEfforts: ['low', 'high', 'max'] };
	const xhighOnly: ModelInfo = { id: 'xhigh-model', reasoningEfforts: ['high', 'xhigh'] };
	const both: ModelInfo = { id: 'both', reasoningEfforts: ['high', 'xhigh', 'max'] };
	const tune = (reasoningEffort: GenerationSettings['reasoningEffort'], model?: ModelInfo) =>
		buildGenerationTuning({ ...DEFAULT_GENERATION_SETTINGS, reasoningEffort }, policy, 'none', null, false, null, model);

	expect(effortOptions(policy, glmModel)).toEqual(['auto', 'low', 'high', 'max']);
	expect(effortOptions(policy, both)).toEqual(['auto', 'high', 'xhigh', 'max']);
	expect(effortOptions(policy)).toEqual(['auto']);
	expect(selectedReasoningEffort('max', effortOptions(policy, xhighOnly))).toBe('xhigh');
	expect(tune('max', glmModel)?.reasoningEffort).toBe('max');
	expect(tune('xhigh', both)?.reasoningEffort).toBe('xhigh');
	expect(tune('max', both)?.reasoningEffort).toBe('max');
	expect(tune('max', xhighOnly)?.reasoningEffort).toBe('xhigh');
	expect(tune('xhigh', glmModel)?.reasoningEffort).toBeUndefined();
	expect(tune('medium', glmModel)?.reasoningEffort).toBeUndefined();
	expect(tune('max')?.reasoningEffort).toBeUndefined();
});

test('retry attempts ride the tuning only for a provider that declares retry, and only when on', () => {
	const tune = (retryAttempts: number, retry: boolean) =>
		buildGenerationTuning({ ...DEFAULT_GENERATION_SETTINGS, retryAttempts }, null, 'none', null, false, null, undefined, retry);

	expect(googleaistudio.retry).toEqual({ statuses: [503] });
	expect(tune(3, true)).toEqual({ retryAttempts: 3 });
	expect(tune(0, true)).toBeUndefined();
	expect(tune(3, false)).toBeUndefined();
	expect(tune(99, true)).toEqual({ retryAttempts: 99 });
	expect(tune(-1, true)).toBeUndefined();
	expect(DEFAULT_GENERATION_SETTINGS.retryAttempts).toBe(3);
});
