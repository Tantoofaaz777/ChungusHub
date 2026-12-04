/**
 * NanoGPT: an OpenAI-compatible aggregator at https://nano-gpt.com/api/v1.
 * The detailed model catalog supplies reasoning effort levels. Sampling uses the
 * documented provider-wide allow-list. The balance endpoint enables the ledger.
 * Docs: https://docs.nano-gpt.com/api-reference/endpoint/chat-completion
 *       https://docs.nano-gpt.com/api-reference/endpoint/models
 *       https://docs.nano-gpt.com/api-reference/endpoint/check-balance
 */
import type { ModelInfo, ProviderAccount, ReasoningEffort } from '../types';
import type { ProviderProfile, ProviderRuntime } from './types';
import { num } from './util';

const REASONING_EFFORTS = {
	off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max'
} satisfies Record<ReasoningEffort, string>;

function normalizeModel(raw: Record<string, unknown>): Partial<ModelInfo> | null {
	if (raw.available === false) return null;
	const advertised = raw.reasoning_efforts;
	const reasoningEfforts = Array.isArray(advertised)
		? (Object.keys(REASONING_EFFORTS) as ReasoningEffort[]).filter(level => advertised.includes(REASONING_EFFORTS[level]))
		: undefined;
	// NanoGPT reports USD per million tokens. ModelInfo stores USD per token.
	const price = raw.pricing as Record<string, unknown> | null | undefined;
	const prompt = num(price?.prompt);
	const completion = num(price?.completion);
	return {
		reasoningEfforts,
		...(reasoningEfforts?.length ? { isReasoning: true } : {}),
		pricing: prompt === undefined && completion === undefined ? undefined : {
			prompt: prompt === undefined ? undefined : prompt / 1_000_000,
			completion: completion === undefined ? undefined : completion / 1_000_000
		}
	};
}

/**
 * POST /api/check-balance → { usd_balance, nano_balance, nanoDepositAddress },
 * all numeric STRINGs (num() parses them). Note the endpoint lives at /api/... ,
 * one level ABOVE the /api/v1 baseUrl, so we climb out with a `../` segment:
 * `${baseUrl}/../check-balance` = `https://nano-gpt.com/api/v1/../check-balance`,
 * which the URL parser collapses to `https://nano-gpt.com/api/check-balance`.
 * Auth rides the shared `Authorization: Bearer <key>` header (NanoGPT accepts it
 * interchangeably with x-api-key); if it ever rejects Bearer here this throws
 * rather than reporting a phantom balance.
 */
async function fetchAccount(rt: ProviderRuntime): Promise<ProviderAccount> {
	const res = await rt.request('/../check-balance', { method: 'POST' });
	if (!res.ok) throw new Error(await rt.extractError(res));
	const data = (await res.json()) as Record<string, unknown> | undefined;
	if (!data || data.usd_balance === undefined) throw new Error('NanoGPT returned an unexpected /check-balance response');

	return {
		label: null,
		limit: null,
		limitRemaining: null,
		limitReset: null,
		usage: 0,
		usageDaily: 0,
		usageWeekly: 0,
		usageMonthly: 0,
		isFreeTier: false,
		isManagementKey: false,
		expiresAt: null,
		balance: num(data.usd_balance) ?? null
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
	caching: { mode: 'auto' },
	fetchAccount
	// No service_tier honoured at the account level; no model-endpoints listing.
};
