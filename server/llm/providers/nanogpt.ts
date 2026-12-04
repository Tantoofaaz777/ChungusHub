/**
 * NanoGPT: an OpenAI-compatible aggregator at https://nano-gpt.com/api/v1.
 * The detailed model catalog supplies reasoning effort levels. Sampling uses the
 * documented provider-wide allow-list.
 * Docs: https://docs.nano-gpt.com/api-reference/endpoint/chat-completion
 *       https://docs.nano-gpt.com/api-reference/endpoint/models
 */
import type { ModelInfo, ReasoningEffort } from '../types';
import type { ProviderProfile } from './types';

const REASONING_EFFORTS = {
	off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max'
} satisfies Record<ReasoningEffort, string>;

function normalizeModel(raw: Record<string, unknown>): Partial<ModelInfo> | null {
	if (raw.available === false) return null;
	const advertised = raw.reasoning_efforts;
	const reasoningEfforts = Array.isArray(advertised)
		? (Object.keys(REASONING_EFFORTS) as ReasoningEffort[]).filter(level => advertised.includes(REASONING_EFFORTS[level]))
		: undefined;
	return {
		reasoningEfforts,
		...(reasoningEfforts?.length ? { isReasoning: true } : {}),
		// Omit prices from the normalized catalog, including the generic price fields.
		pricing: undefined
	};
}

export const nanogpt: ProviderProfile = {
	name: 'nanogpt',
	displayName: 'NanoGPT',
	defaultBaseUrl: 'https://nano-gpt.com/api/v1',
	requiresApiKey: true,
	baseUrlEditable: false,
	modelListQuery: { detailed: 'true' },
	normalizeModel,
	// Documented /chat/completions sampling fields whose names match sampling.ts's
	// fixed apiField (max_tokens is universal, so it's implicit and not listed).
	// max_completion_tokens is intentionally excluded: NanoGPT documents max_tokens.
	paramPolicy: ['temperature', 'top_p', 'top_k', 'min_p', 'top_a', 'repetition_penalty', 'frequency_penalty', 'presence_penalty', 'seed'],
	reasoning: { efforts: REASONING_EFFORTS, modelEfforts: true, exclude: true },
	// image_url parts (base64 png/jpeg/webp) and `detail` are supported.
	media: { images: true, detail: true },
	// Treated as automatic: OpenAI/Gemini routes cache automatically and reads are
	// reported. (Claude routes accept explicit cache_control, but that's per-model,
	// so it is kept out of the explicit path until it can be gated safely.)
	caching: { mode: 'auto' }
	// No service_tier honoured at the account level; no model-endpoints listing.
};
