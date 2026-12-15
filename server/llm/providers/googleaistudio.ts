/**
 * Google AI Studio (Gemini) via its OpenAI-compatibility layer. The compat
 * /chat/completions documents a narrow slice of OpenAI sampling fields:
 * temperature, top_p, frequency_penalty, presence_penalty and seed are accepted
 * and genuinely honoured (Gemini has native frequency/presence penalties), so
 * they form the allow-list. max_tokens is universal (sent by the shared class).
 * Everything else is deliberately OUT:
 *   - top_k is Gemini-native but NOT a compat field, reachable only through
 *     extra_body.google (generationConfig.topK), which this layer doesn't build,
 *     so surfacing a Top K slider would silently do nothing.
 *   - min_p / top_a / repetition_penalty aren't Gemini concepts at all.
 * service_tier selects Flex or Priority on supported models. The live /models
 * endpoint can return resource names prefixed with models/.
 * Docs: https://ai.google.dev/gemini-api/docs/openai
 */
import type { ProviderProfile } from './types';
import { googleAiModelId, supportsGoogleAiServiceTiers } from '../../../shared/google-ai';

export const googleaistudio: ProviderProfile = {
	name: 'googleaistudio',
	displayName: 'Google AI Studio',
	defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
	requiresApiKey: true,
	baseUrlEditable: false,
	// OpenAI-compat sampling fields Gemini documents + honours (max_tokens universal).
	paramPolicy: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
	serviceTier: true,
	normalizeModel(raw) {
		return typeof raw.id === 'string' ? { id: googleAiModelId(raw.id) } : {};
	},
	prepareCompletion(body, options) {
		const model = googleAiModelId(options.model);
		body.model = model;
		if (options.params?.service_tier === 'flex' && body.service_tier !== 'flex') {
			throw new Error('Google AI Studio Flex conflicts with service_tier in Custom body. Remove that field or set it to flex.');
		}
		if ((body.service_tier === 'flex' || body.service_tier === 'priority') && !supportsGoogleAiServiceTiers(model)) {
			throw new Error(`Google AI Studio does not list ${model} for the selected service tier. Choose Standard or a supported model such as gemini-3.8-flash.`);
		}
		if (typeof body.service_tier === 'string' && body.service_tier) options.onServiceTier?.('requested', body.service_tier);
	},
	completionHeaderError(headers, body, onServiceTier) {
		const served = headers.get('x-gemini-service-tier')?.trim().toLowerCase();
		if (served) onServiceTier?.('reported', served);
		if (body.service_tier === 'flex' && served && served !== 'flex') {
			return `Google AI Studio reported ${served} for this Flex request. Check the service tier in Google AI Studio.`;
		}
	},
	completionStreamStartTimeoutMs(body) {
		if (body.service_tier === 'flex') return 15 * 60 * 1000;
	},
	// `reasoning_effort` maps to thinking_level internally (none disables thinking on
	// models that allow it). Thinking-text visibility only exists via extra_body.google
	// include_thoughts, whose response shape our parser doesn't speak, so it is not offered.
	reasoning: {
		efforts: { off: 'none', low: 'low', medium: 'medium', high: 'high' }
	},
	// Every current Gemini model is vision-capable; base64 data URLs documented.
	// image_url.detail is silently ignored by the compat layer, so it stays off.
	media: { images: true },
	// Implicit automatic caching on Gemini 2.5+ (explicit cached-content objects need a
	// separate API we don't drive); no cache_control on the compat layer, no opt-out.
	// Reads report under usage.total_cached_tokens.
	caching: { mode: 'auto' },
	// 503 = the model or Flex capacity is overloaded; it is answered before any output, so the
	// same request can be repeated without duplicating text. Off until a connection opts in.
	retry: { statuses: [503] }
};
