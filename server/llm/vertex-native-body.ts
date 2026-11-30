import { customBodyError, mergeCustomBody, type CustomBody } from '../../shared/custom-body';
import { loadImage } from './media';
import type { LLMCompletionOptions } from './types';

const GENERATION_FIELDS = {
	temperature: 'temperature', top_p: 'topP', top_k: 'topK', frequency_penalty: 'frequencyPenalty',
	presence_penalty: 'presencePenalty', seed: 'seed', max_tokens: 'maxOutputTokens',
	max_completion_tokens: 'maxOutputTokens', stop: 'stopSequences', n: 'candidateCount'
} as const;

const THINKING_FIELDS: Record<string, string> = {
	include_thoughts: 'includeThoughts', thinking_level: 'thinkingLevel', thinking_budget: 'thinkingBudget'
};

function object(value: unknown): CustomBody | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as CustomBody : undefined;
}

/** Translate the supported thinking formats while preserving provider-specific Custom Bodies on their original endpoint. */
function nativeOverrides(custom: CustomBody, hasThinkingLevels: boolean): CustomBody | undefined {
	const { extra_body, generationConfig, reasoning_effort, safetySettings, cachedContent, ...flat } = custom;
	const extra = object(extra_body);
	const { google, generationConfig: legacyConfig, safetySettings: legacySafety, ...extraFields } = extra ?? {};
	const googleFields = object(google);
	const { thinking_config, thought_tag_marker: _tag, safety_settings, cached_content, tools, ...compatFields } = googleFields ?? {};
	if ((extra_body !== undefined && !extra) || (google !== undefined && !googleFields) ||
		Object.keys(extraFields).length || Object.keys(compatFields).length ||
		Object.keys(flat).some(key => !Object.hasOwn(GENERATION_FIELDS, key))) return undefined;
	if ((generationConfig !== undefined && !object(generationConfig)) || (legacyConfig !== undefined && !object(legacyConfig)) ||
		(thinking_config !== undefined && !object(thinking_config))) return undefined;
	const effort = typeof reasoning_effort === 'string' ? reasoning_effort.toUpperCase() : '';
	if (reasoning_effort !== undefined && (!hasThinkingLevels || !['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'].includes(effort))) return undefined;

	const explicitThinking = object(thinking_config);
	const thinking: CustomBody = explicitThinking ? Object.fromEntries(Object.entries(explicitThinking)
		.map(([key, value]) => [Object.hasOwn(THINKING_FIELDS, key) ? THINKING_FIELDS[key] : key, value])) : {};
	if (effort && !explicitThinking && !object(legacyConfig)?.thinkingConfig && !object(generationConfig)?.thinkingConfig) thinking.thinkingLevel = effort;
	const config = mergeCustomBody({
		...Object.fromEntries(Object.entries(flat).map(([key, value]) => [GENERATION_FIELDS[key as keyof typeof GENERATION_FIELDS], value])),
		...(Object.keys(thinking).length ? { thinkingConfig: thinking } : {})
	}, object(legacyConfig)) as CustomBody;
	const overrides: CustomBody = { generationConfig: mergeCustomBody(config, object(generationConfig)) as CustomBody };
	for (const [key, value] of [['safetySettings', safetySettings ?? legacySafety ?? safety_settings],
		['cachedContent', cachedContent ?? cached_content], ['tools', tools]] as const) {
		if (value !== undefined) overrides[key] = value;
	}
	return overrides;
}

/** Undefined leaves legacy models and Chat Completions-specific options on the compatible API. */
export function vertexNativeBody(model: string, options: LLMCompletionOptions): Record<string, unknown> | undefined {
	if (!/^google\/gemini-(?:2\.5|[3-9]\d*)(?:[.-]|$)/.test(model)) return undefined;
	if (options.customBody !== undefined) {
		const error = customBodyError(options.customBody);
		if (error) throw new Error(`Custom body: ${error}`);
	}
	const overrides = nativeOverrides(options.customBody ?? {}, !model.startsWith('google/gemini-2.5'));
	if (!overrides) return undefined;

	const config: CustomBody = { thinkingConfig: { includeThoughts: true } };
	if (options.maxTokens !== undefined) config.maxOutputTokens = options.maxTokens;
	if (options.temperature !== undefined) config.temperature = options.temperature;
	if (options.stop) config.stopSequences = options.stop;
	for (const [key, value] of Object.entries(options.params ?? {})) {
		if (Object.hasOwn(GENERATION_FIELDS, key)) config[GENERATION_FIELDS[key as keyof typeof GENERATION_FIELDS]] = value;
	}

	const firstTurn = options.messages.findIndex(message => message.role !== 'system');
	const systems = firstTurn > 0 ? options.messages.slice(0, firstTurn) : [];
	const contents = options.messages.slice(systems.length).map(message => ({
		role: message.role === 'assistant' ? 'model' : 'user',
		parts: [
			...(message.content ? [{ text: message.content }] : []),
			...(message.images ?? []).map(path => {
				const { mediaType, base64 } = loadImage(path);
				return { inlineData: { mimeType: mediaType, data: base64 } };
			})
		]
	}));
	const body = mergeCustomBody({
		contents,
		...(systems.length ? { systemInstruction: { parts: systems.map(message => ({ text: message.content })) } } : {}),
		generationConfig: config
	}, overrides);
	const thinking = object(object(body.generationConfig)?.thinkingConfig);
	if (typeof thinking?.thinkingLevel === 'string') thinking.thinkingLevel = thinking.thinkingLevel.toUpperCase();
	return body;
}
