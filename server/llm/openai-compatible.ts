import type {
	LLMProviderConfig,
	LLMCompletionOptions,
	LLMCompletionResult,
	LLMMessage,
	GenerationTuning,
	ModelInfo,
	ModelEndpoint,
	ProviderAccount
} from './types';
import { num } from './providers/util';
import { imageDataUrl } from './media';
import { mergeCustomBody, type CustomBody } from '../../shared/custom-body';
import {
	createInlineReasoningParser,
	extractInlineReasoning,
	stripResidualMarkers,
	type InlineReasoningParser
} from './inline-reasoning';
import type { ChatProvider, ProviderProfile, ProviderRuntime } from './providers/types';
import { normalizeRetryAttempts } from '../../shared/retry';
import {
	timedFetch,
	retryDelayMs,
	abortableSleep,
	readBodyCapped,
	readJsonCapped,
	sseData,
	CONTROL_TIMEOUT_MS,
	COMPLETION_START_BACKSTOP_MS,
	MAX_CONTROL_BODY_BYTES,
	MAX_COMPLETION_BODY_BYTES,
	MAX_ERROR_BODY_BYTES
} from './net';

/**
 * Generic OpenAI-compatible chat provider. Handles streaming + non-streaming
 * completions, thinking extraction (reasoning_content / reasoning / thinking
 * fields, plus inline markers via inline-reasoning.ts, disabled per request
 * when `tuning.parseInlineReasoning` is false), credential validation, and
 * live model listing.
 *
 * Everything that differs between providers lives in a ProviderProfile: default
 * endpoint, auth, extra headers, which sampling params the API accepts, and
 * optional hooks for provider-specific /models shaping, account snapshots and
 * endpoint listing. The class itself stays provider-agnostic.
 *
 * Model lists are always fetched live from /models: we never fall back to a
 * stale hardcoded list, so a broken endpoint surfaces as an error instead of
 * silently offering models that may not exist.
 *
 * All network I/O runs through the shared guards in net.ts: headers deadlines,
 * per-chunk idle timeouts and body size caps, so a wedged or hostile endpoint
 * fails loudly instead of hanging a generation or buffering without bound.
 */

/** Endpoint paths a user pastes whole (LM Studio's UI shows `.../v1/models`; docs
 *  everywhere show `.../v1/chat/completions`); their stem joins the probe candidates. */
const ENDPOINT_SUFFIXES = ['/chat/completions', '/models'];

/**
 * What GET /models against the candidate bases established:
 *  - 'api':     a candidate PROVED it serves the API (a JSON model list came back).
 *               `base` is pinned and `models` carries the raw list entries.
 *  - 'engaged': a server answered at `base` (auth rejection, server error) but the
 *               list is unreadable. Held, never pinned; the response body is unread.
 *  - 'none':    nothing served a model list; `message` names every URL tried.
 */
type ModelsProbe =
	| { kind: 'api'; base: string; models: Record<string, unknown>[] }
	| { kind: 'engaged'; base: string; response: Response }
	| { kind: 'none'; message: string };

export class OpenAICompatibleProvider implements ChatProvider {
	readonly name: string;
	readonly displayName: string;
	readonly supportsStreaming = true;
	readonly availableModels = [] as const;

	private readonly defaultBaseUrl: string;
	private readonly requiresApiKey: boolean;
	private readonly profile: ProviderProfile;
	private readonly extraHeaders: Record<string, string>;
	private apiKey = '';
	protected baseUrl: string;
	/** Typed base URL → the base that PROVED it serves the API (a JSON model list
	 *  answered there). Nothing weaker is ever pinned. See probeModels(). */
	private readonly resolvedBases = new Map<string, string>();

	constructor(profile: ProviderProfile) {
		this.profile = profile;
		this.name = profile.name;
		this.displayName = profile.displayName;
		this.defaultBaseUrl = profile.defaultBaseUrl;
		this.baseUrl = profile.defaultBaseUrl;
		this.requiresApiKey = profile.requiresApiKey;
		this.extraHeaders = profile.extraHeaders ?? {};
	}

	configure(config: LLMProviderConfig): void {
		this.apiKey = config.apiKey;
		// Trailing slashes are stripped here so every `${base}/path` concat below stays
		// well-formed: a pasted ".../v1/" would otherwise request ".../v1//models".
		this.baseUrl = config.baseUrl?.trim().replace(/\/+$/, '') || this.defaultBaseUrl;
	}

	/**
	 * The base URLs a bring-your-own endpoint might live at, in the order we try
	 * them: exactly what the user typed, then (when the paste is a full endpoint
	 * URL) its stem, then the stem's /v1-toggled twin. Which shape is right is
	 * genuinely unknowable from the string: llama.cpp and LiteLLM answer both at
	 * the root and under /v1, LM Studio and Ollama only under /v1, and a gateway
	 * path can end in something else entirely (Cloudflare's `/openai`, Azure's
	 * deployment path) while still carrying a /v1 mid-path. So candidates are only
	 * ever suggestions for the probe to verify; nothing is rewritten on a guess.
	 * A fixed base URL has one candidate and never probes, and a URL carrying a
	 * query or hash gets no derived candidates, since path surgery there makes garbage.
	 */
	private baseCandidates(url: string): string[] {
		if (!this.profile.baseUrlEditable) return [url];
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return [url]; // let the request itself fail loudly with fetch's own error
		}
		if (parsed.search || parsed.hash) return [url];
		const candidates: string[] = [];
		const push = (u: string) => {
			if (!candidates.includes(u)) candidates.push(u);
		};
		push(url);
		// Suffixes are detected on the parsed pathname but sliced off the raw string,
		// so the rest of the URL text survives exactly as typed.
		const suffix = ENDPOINT_SUFFIXES.find((s) => parsed.pathname.endsWith(s));
		const stem = suffix ? url.slice(0, -suffix.length) : url;
		if (suffix) push(stem);
		push(stem.endsWith('/v1') ? stem.slice(0, -'/v1'.length) : `${stem}/v1`);
		return candidates;
	}

	/**
	 * Base URL for a completion request. A pin costs nothing; an unpinned BYO
	 * endpoint costs one probe walk the first time this process sends to it (the
	 * model list normally resolves it well before any generation). When nothing
	 * proves: an engaged base wins (the endpoint's real auth/server error is the
	 * truthful thing for the POST to surface), else the typed URL stands, because
	 * an endpoint serving only /chat/completions and no /models must still get its
	 * request, with the POST's own failure as the loud signal.
	 */
	private async resolveBase(typed: string, headers: Record<string, string>): Promise<string> {
		const pinned = this.resolvedBases.get(typed);
		if (pinned) return pinned;
		if (this.baseCandidates(typed).length === 1) return typed;
		const probe = await this.probeModels(typed, headers);
		if (probe.kind === 'engaged') {
			await probe.response.body?.cancel().catch(() => {});
			return probe.base;
		}
		return probe.kind === 'api' ? probe.base : typed;
	}

	/** The URL that proved it serves the API, when it differs from the typed one (null otherwise). */
	resolvedBaseUrl(): string | null {
		const found = this.resolvedBases.get(this.baseUrl);
		return found && found !== this.baseUrl ? found : null;
	}

	private headers(): Record<string, string> {
		const h: Record<string, string> = { 'Content-Type': 'application/json', ...this.extraHeaders };
		if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
		return h;
	}

	/**
	 * Assemble the /chat/completions request body. The ONE place model/messages/sampling
	 * fields become a body, so every completion sends the same parameter set
	 * (max_tokens, temperature, stop, provider routing, and every sampling knob in
	 * `params`). `extra` carries only request-mode flags. `params` is
	 * merged last so it wins, exactly as the API expects.
	 */
	private buildRequestBody(
		o: {
			model: string;
			messages: unknown;
			maxTokens?: number;
			temperature?: number;
			stop?: string[];
			providerRouting?: Record<string, unknown>;
			params?: Record<string, string | number>;
			customBody?: CustomBody;
			tuning?: GenerationTuning;
		},
		extra: Record<string, unknown>
	): Record<string, unknown> {
		const body: Record<string, unknown> = { model: o.model, messages: o.messages, ...extra };
		if (o.maxTokens !== undefined) body.max_tokens = o.maxTokens;
		if (o.temperature !== undefined) body.temperature = o.temperature;
		if (o.stop) body.stop = o.stop;
		if (o.providerRouting) body.provider = o.providerRouting;
		if (o.tuning) this.applyTuning(body, o.tuning);
		if (o.params) Object.assign(body, o.params);
		return mergeCustomBody(body, o.customBody);
	}

	/**
	 * Translate the user's response tuning into this provider's documented wire
	 * fields, per the profile's descriptors. Anything the profile doesn't declare
	 * is skipped: the client hides those controls for this provider, so a value
	 * left over from another connection must not leak into the request.
	 */
	private applyTuning(body: Record<string, unknown>, tuning: GenerationTuning): void {
		// A BYO profile knows no dialect of its own, so the request carries the one its
		// connection declared. Gated on 'declared' rather than merged: a provider whose
		// dialect we DO know must never be overridable from the wire.
		const r = this.profile.reasoning === 'declared' ? tuning.reasoningPolicy : this.profile.reasoning;
		if (r) {
			const effort = tuning.reasoningEffort;
			if (effort === 'off' && r.offViaThinking) {
				body.thinking = { type: 'disabled' };
			} else if (effort && r.efforts?.[effort] !== undefined) {
				if (r.effortField === 'reasoning-object') {
					body.reasoning = { ...(body.reasoning as Record<string, unknown>), effort: r.efforts[effort] };
				} else {
					body.reasoning_effort = r.efforts[effort];
				}
			}
			if (tuning.showReasoning === false && r.exclude) {
				body.reasoning = { ...(body.reasoning as Record<string, unknown>), exclude: true };
			}
		}
		if (this.profile.verbosity && tuning.verbosity) {
			body.verbosity = tuning.verbosity;
		}
	}

	/**
	 * Expand messages that carry image attachments into OpenAI multimodal content
	 * arrays (text part + one image_url part per attachment), loading each image
	 * from server storage. Text-only messages keep their plain-string content (an
	 * identical wire shape to before), so providers that never see images are
	 * untouched. The client only leaves `images` on messages when the provider's media policy + model
	 * modalities allow it.
	 */
	private toWireMessages(messages: LLMMessage[], tuning?: GenerationTuning): unknown {
		// Only place `cache_control` for a provider that caches explicitly AND when the user
		// turned caching on for this request. Auto-caching providers cache server-side with no
		// field; sending the marker to their strict APIs would 4xx.
		const cache = this.profile.caching?.mode === 'explicit' && tuning?.promptCaching === true;
		// Fast path: no images and no caching → the plain messages, images stripped, as before.
		if (!cache && !messages.some((m) => m.images?.length)) {
			return messages.map(({ images: _images, ...m }) => m);
		}
		const media = this.profile.media;
		const detail = media?.detail ? tuning?.imageDetail : undefined;
		const wire = messages.map((message) => {
			const { images, ...m } = message;
			if (!images?.length) return { ...m } as Record<string, unknown>;
			const parts: Record<string, unknown>[] = [];
			if (m.content) parts.push({ type: 'text', text: m.content });
			for (const path of images) {
				const url = imageDataUrl(path);
				parts.push({
					type: 'image_url',
					// Mistral takes image_url as a bare string; everyone else as {url, detail?}.
					image_url: media?.shape === 'string' ? url : { url, ...(detail ? { detail } : {}) }
				});
			}
			return { ...m, content: parts };
		});
		if (cache) this.markCacheBreakpoints(wire, tuning?.cacheTtl);
		return wire;
	}

	/**
	 * Stamp `cache_control` on the two stable breakpoints roleplay reuses every
	 * turn: the (static) system preamble and the end of the conversation prefix. Marking the
	 * final message writes the cache this turn so next turn's longer history reads it back.
	 * String content is lifted into a one-item text part to carry the marker; an existing
	 * content-part array (images) gets it on the last part. Two breakpoints, well under the
	 * 4-per-request limit. `ttl` selects the cache lifetime where the upstream honours 1h
	 * (Anthropic via OpenRouter); the field is ignored by upstreams that only do 5m. Only
	 * ever called for an explicit-caching profile with caching enabled this request.
	 */
	private markCacheBreakpoints(wire: Record<string, unknown>[], ttl?: '5m' | '1h'): void {
		if (!wire.length) return;
		const control = ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
		const stamp = (msg: Record<string, unknown> | undefined): void => {
			if (!msg) return;
			if (typeof msg.content === 'string') {
				if (!msg.content) return;
				msg.content = [{ type: 'text', text: msg.content, cache_control: { ...control } }];
			} else if (Array.isArray(msg.content) && msg.content.length) {
				const last = msg.content[msg.content.length - 1] as Record<string, unknown>;
				if (last && typeof last === 'object') last.cache_control = { ...control };
			}
		};
		stamp(wire.find((m) => m.role === 'system'));
		stamp(wire[wire.length - 1]);
	}

	/**
	 * Cache-hit token count, normalized across the shapes providers report it in: OpenAI-style
	 * nesting (OpenAI / OpenRouter / xAI / Mistral / Z.AI), Moonshot's top-level `cached_tokens`,
	 * DeepSeek's `prompt_cache_hit_tokens`, and Gemini's `total_cached_tokens`. 0 when none present.
	 */
	private cachedTokensFrom(u: Record<string, any> | undefined): number {
		if (!u) return 0;
		return (
			num(u.prompt_tokens_details?.cached_tokens) ??
			num(u.cached_tokens) ??
			num(u.prompt_cache_hit_tokens) ??
			num(u.total_cached_tokens) ??
			0
		);
	}

	async complete(options: LLMCompletionOptions): Promise<LLMCompletionResult> {
		if (this.requiresApiKey && !this.apiKey) {
			throw new Error(`${this.displayName} API key not configured`);
		}

		if (!options.model) {
			throw new Error(`${this.displayName}: no model selected. Pick a model in settings.`);
		}

		const isStreaming = !!options.onToken;
		// Snapshot the connection's wire identity BEFORE the first await: the registry
		// reuses one instance per provider and configure() mutates it, so a concurrent
		// request for another connection must not swap the key or URL under a request
		// that is still resolving its base.
		const typed = this.baseUrl;
		const headers = this.headers();
		const body = this.buildRequestBody(
			{ ...options, messages: this.toWireMessages(options.messages, options.tuning) },
			{
				stream: isStreaming,
				...(isStreaming ? { stream_options: { include_usage: true } } : {})
			}
		);
		this.profile.prepareCompletion?.(body, options);

		const url = `${await this.resolveBase(typed, headers)}/chat/completions`;
		const serialized = JSON.stringify(body);
		// Only a provider that declares `retry` ever repeats a request, and only when the
		// connection asked (tuning.retryAttempts, clamped here because it arrives off the wire).
		const retryStatuses = this.profile.retry?.statuses ?? [];
		const maxRetries = retryStatuses.length ? normalizeRetryAttempts(options.tuning?.retryAttempts) : 0;
		let retries = 0;
		let response: Response;
		for (;;) {
			response = await timedFetch(
				url,
				{ method: 'POST', headers, body: serialized, signal: options.signal },
				COMPLETION_START_BACKSTOP_MS,
				`${this.displayName} completion`
			);
			if (response.ok) break;
			// A refusal at the start of the call produced nothing, so repeating the identical
			// request cannot duplicate text, and the tier/model asked for never changes.
			if (retries < maxRetries && retryStatuses.includes(response.status)) {
				const wait = retryDelayMs(retries, response.headers.get('retry-after'));
				await response.body?.cancel().catch(() => {});
				retries++;
				console.warn(`[${this.displayName}] HTTP ${response.status}: retry ${retries}/${maxRetries} in ${(wait / 1000).toFixed(1)}s`);
				options.onRetry?.({ service: this.displayName, status: response.status, attempt: retries, max: maxRetries, delayMs: wait });
				await abortableSleep(wait, options.signal);
				continue;
			}
			const message = await this.extractErrorMessage(response);
			throw new Error(retries ? `${message} (still failing after ${retries} ${retries === 1 ? 'retry' : 'retries'})` : message);
		}
		// The last refusal was waited out and this attempt got through: the notice is over.
		if (retries) options.onRetry?.(null);
		const headerError = this.profile.completionHeaderError?.(response.headers, body, options.onServiceTier);
		if (headerError) {
			await response.body?.cancel().catch(() => {});
			throw new Error(headerError);
		}
		if (isStreaming) return this.streamCompletion(response, body, options);

		const data = (await readJsonCapped(
			response,
			MAX_COMPLETION_BODY_BYTES,
			`${this.displayName} completion response`
		)) as Record<string, any>;
		const providerError = this.responseError(data);
		if (providerError) throw new Error(`${this.displayName}: ${providerError}`);

		const choice = data?.choices?.[0];
		const finish = this.completionFinish(choice?.finish_reason);
		if (!choice || (!choice.message && finish.finishReason !== 'error')) {
			throw new Error(`${this.displayName} returned a completion with no choices`);
		}
		const message = choice.message ?? {};

		let thinking: string | null = null;
		let content = message.content ?? '';

		if (message.reasoning_content) {
			thinking = message.reasoning_content;
		}
		if (message.reasoning) {
			thinking = thinking ? thinking + '\n' + message.reasoning : message.reasoning;
		}
		if (message.thinking) {
			thinking = thinking ? thinking + '\n' + message.thinking : message.thinking;
		}

		if (options.tuning?.parseInlineReasoning !== false) {
			const extracted = extractInlineReasoning(content);
			content = extracted.content;
			if (extracted.reasoning) {
				thinking = thinking ? thinking + '\n' + extracted.reasoning : extracted.reasoning;
			}
		} else {
			content = content.trim();
		}
		if (thinking !== null) thinking = stripResidualMarkers(thinking) || null;

		return {
			content,
			thinking,
			...finish,
			usage: {
				promptTokens: data.usage?.prompt_tokens ?? 0,
				completionTokens: data.usage?.completion_tokens ?? 0,
				totalTokens: data.usage?.total_tokens ?? 0,
				cachedTokens: this.cachedTokensFrom(data.usage)
			},
			model: data.model,
			provider: this.name
		};
	}

	private async streamCompletion(
		response: Response,
		body: Record<string, unknown>,
		options: LLMCompletionOptions
	): Promise<LLMCompletionResult> {
		const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
		if (mediaType === 'application/json') {
			const data = (await readJsonCapped(
				response,
				MAX_ERROR_BODY_BYTES,
				`${this.displayName} stream response`
			)) as Record<string, unknown>;
			const error = this.responseError(data);
			throw new Error(error
				? `${this.displayName}: ${error}`
				: `${this.displayName} returned JSON when an event stream was requested.`);
		}

		let content = '';
		let thinking = '';
		let providerFinishReason: string | null = null;
		let cancelled = false;
		let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };

		const emitThinking = (t: string) => {
			thinking += t;
			options.onThinkingToken?.(t);
		};
		const emitContent = (t: string) => {
			content += t;
			options.onToken?.(t);
		};
		const inlineParser = this.inlineParserFor(options.tuning, emitThinking, emitContent);

		try {
			for await (const data of sseData(response, `${this.displayName} stream`, this.profile.completionStreamStartTimeoutMs?.(body))) {
				if (data === '[DONE]') continue;

				// Parse in its own try so ONLY malformed JSON is skipped. A catch around the
				// whole handler would swallow real errors from the branches below with it.
				let parsed: Record<string, any>;
				try {
					parsed = JSON.parse(data);
				} catch (e) {
					// Don't echo the chunk itself: it can carry chat content.
					console.warn(`[${this.displayName}] Failed to parse SSE chunk (${data.length} chars):`, e);
					continue;
				}

				// A mid-stream error event ends the generation: fail loud, never return
				// the partial accumulation as a quietly "successful" completion.
				const streamError = this.responseError(parsed);
				if (streamError) throw new Error(`${this.displayName}: ${streamError}`);

				const choice = parsed.choices?.[0];

				// Take the first reasoning field present, not all three: a provider that
				// echoes the same text under two keys would otherwise double-count it.
				const reasoningDelta =
					choice?.delta?.reasoning_content ?? choice?.delta?.reasoning ?? choice?.delta?.thinking;
				if (reasoningDelta) {
					emitThinking(reasoningDelta);
				}

				const contentDelta = choice?.delta?.content;
				if (contentDelta) {
					if (inlineParser) inlineParser.push(contentDelta);
					else emitContent(contentDelta);
				}

				if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
					providerFinishReason = choice.finish_reason;
				}

				if (parsed.usage) {
					usage = {
						promptTokens: parsed.usage.prompt_tokens ?? 0,
						completionTokens: parsed.usage.completion_tokens ?? 0,
						totalTokens: parsed.usage.total_tokens ?? 0,
						cachedTokens: this.cachedTokensFrom(parsed.usage)
					};
				}
			}
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				cancelled = true;
			} else {
				throw error;
			}
		}

		// Release any held-back partial delimiter (stream ended mid-tag) so it isn't lost.
		inlineParser?.flush();

		// A stream that closed with no content and no finish signal is truncated, not
		// empty-by-choice, so fail loud instead of rendering a blank message (same guard +
		// rationale described above).
		if (!providerFinishReason && !content.trim() && !cancelled) {
			throw new Error(
				`${this.displayName}: the response stream closed before the model produced any output, and without a finish signal. The endpoint likely ended the connection early (for a local server, often during prompt processing or without keepalives). Try again, or raise the endpoint's idle/read limit.`
			);
		}

		const finish = cancelled
			? { finishReason: 'cancelled' as const }
			: this.completionFinish(providerFinishReason ?? 'stop');
		return {
			content: inlineParser ? stripResidualMarkers(content) : content.trim(),
			thinking: stripResidualMarkers(thinking) || null,
			...finish,
			usage,
			model: body.model as string,
			provider: this.name
		};
	}

	/** Streaming inline-marker parser, or null when the user disabled parsing for this request. */
	private inlineParserFor(
		tuning: GenerationTuning | undefined,
		onThinking: (token: string) => void,
		onContent: (token: string) => void
	): InlineReasoningParser | null {
		if (tuning?.parseInlineReasoning === false) return null;
		return createInlineReasoningParser({ onThinking, onContent });
	}

	async validateCredentials(): Promise<boolean> {
		if (this.requiresApiKey && !this.apiKey) return false;
		const probe = await this.probeModels(this.baseUrl, this.headers());
		if (probe.kind === 'engaged') {
			await probe.response.body?.cancel().catch(() => {});
			return false;
		}
		// "No API here at all" is not a credential verdict: throw the named error so
		// the editor can say what was tried instead of blaming the key.
		if (probe.kind === 'none') throw new Error(probe.message);
		return true;
	}

	async fetchAvailableModels(): Promise<ModelInfo[]> {
		return this.fetchModelCatalog();
	}

	protected async fetchModelCatalog(baseUrl = this.baseUrl, include?: (raw: Record<string, unknown>) => boolean): Promise<ModelInfo[]> {
		const query = new URLSearchParams(this.profile.modelListQuery).toString();
		const probe = await this.probeModels(baseUrl, this.headers(), query);
		if (probe.kind === 'engaged') throw new Error(await this.extractErrorMessage(probe.response));
		if (probe.kind === 'none') throw new Error(probe.message);
		const models = probe.models
			.filter((m) => typeof m.id === 'string' && (include?.(m) ?? true))
			.map((m) => this.normalizeModel(m))
			.filter((model): model is ModelInfo => model !== null);
		return [...new Map(models.map(model => [model.id, model])).values()];
	}

	/** Normalize one /models entry into ModelInfo, keeping only fields we trust. */
	private normalizeModel(m: Record<string, unknown>): ModelInfo | null {
		const providerFields = this.profile.normalizeModel?.(m);
		if (providerFields === null) return null;
		const arch = m.architecture as Record<string, unknown> | undefined;
		const top = m.top_provider as Record<string, unknown> | undefined;
		const pricing = m.pricing as Record<string, unknown> | undefined;
		const ctx = num(m.context_length) ?? num(top?.context_length);
		const info: ModelInfo = { id: m.id as string };
		if (typeof m.name === 'string') info.name = m.name;
		if (ctx !== undefined) info.contextLength = ctx;
		if (pricing) {
			const prompt = num(pricing.prompt);
			const completion = num(pricing.completion);
			if (prompt !== undefined || completion !== undefined) info.pricing = { prompt, completion };
		}
		if (Array.isArray(arch?.input_modalities)) info.inputModalities = arch!.input_modalities as string[];
		if (Array.isArray(m.supported_parameters)) info.supportedParameters = m.supported_parameters as string[];
		if (num(m.created) !== undefined) info.created = num(m.created);

		// Rich enrichment (OpenRouter exposes these; bare providers leave them undefined).
		if (typeof m.knowledge_cutoff === 'string' && m.knowledge_cutoff) info.knowledgeCutoff = m.knowledge_cutoff;
		if (typeof top?.is_moderated === 'boolean') info.isModerated = top.is_moderated as boolean;
		const maxOut = num(top?.max_completion_tokens) ?? num((m.per_request_limits as Record<string, unknown> | undefined)?.completion_tokens);
		if (maxOut !== undefined) info.maxCompletionTokens = maxOut;
		const defaultTemp = num((m.default_parameters as Record<string, unknown> | undefined)?.temperature);
		if (defaultTemp !== undefined) info.defaultTemperature = defaultTemp;
		const reasoning = m.reasoning as Record<string, unknown> | undefined;
		if (reasoning && (reasoning.mandatory === true || reasoning.default_enabled === true || Array.isArray(reasoning.supported_efforts))) {
			info.isReasoning = true;
		} else if (Array.isArray(m.supported_parameters) && (m.supported_parameters as string[]).includes('reasoning')) {
			info.isReasoning = true;
		}
		// Let the provider profile shape its own /models fields over the generic pass.
		if (providerFields) Object.assign(info, providerFields);
		return info;
	}

	/** Bind the current credentials + base URL into a context for profile hooks.
	 *  The closure keeps the values captured HERE: a hook that awaits between
	 *  requests must not pick up another connection's configure() midway. */
	private runtime(): ProviderRuntime {
		const baseUrl = this.baseUrl;
		const headers = this.headers();
		return {
			baseUrl,
			request: (path, init) =>
				timedFetch(
					`${baseUrl}${path}`,
					{
						...init,
						headers: { ...headers, ...((init?.headers as Record<string, string>) ?? {}) }
					},
					CONTROL_TIMEOUT_MS,
					`${this.displayName} request`
				),
			extractError: (res) => this.extractErrorMessage(res)
		};
	}

	/** Provider endpoints that serve a model, delegated to the profile hook ([] when none). */
	async fetchModelEndpoints(model: string): Promise<ModelEndpoint[]> {
		if (!this.profile.fetchModelEndpoints) return [];
		return this.profile.fetchModelEndpoints(this.runtime(), model);
	}

	/** Account/balance snapshot, delegated to the profile hook (null when none). */
	async fetchAccountInfo(): Promise<ProviderAccount | null> {
		if (!this.profile.fetchAccount) return null;
		return this.profile.fetchAccount(this.runtime());
	}

	/**
	 * GET /models against the candidate bases until one PROVES it serves the API:
	 * only a JSON model list pins a winner. A 404 means "not here, keep walking",
	 * and so does a 200 that is not a model list (an SPA's catch-all index page, a
	 * status page). An auth rejection or server error means a server engaged but
	 * can't be read: it is held as the best answer WITHOUT being pinned, so a later
	 * candidate that positively proves outranks it and nothing sticks while the
	 * user's key is wrong. A pinned base that stops proving is dropped and the walk
	 * re-runs in the same call, so a stack swap behind the same URL heals on the
	 * next use instead of staying broken for the life of the process. An
	 * unreachable host throws naming the typed URL: candidates differ only in
	 * path, so reachability is host-level and walking on would repeat the failure.
	 */
	private async probeModels(typed: string, headers: Record<string, string>, query = ''): Promise<ModelsProbe> {
		const pinned = this.resolvedBases.get(typed);
		const candidates = pinned ? [pinned] : this.baseCandidates(typed);
		// Fixed-endpoint providers (and underivable URLs) have one candidate and no
		// probe: any status there is the provider's own answer, returned as-is.
		const probing = !!pinned || candidates.length > 1;
		let engaged: { base: string; response: Response } | null = null;
		let answered: string | null = null;
		for (const base of candidates) {
			let response: Response;
			try {
				response = await timedFetch(
					`${base}/models${query ? `?${query}` : ''}`,
					{ headers },
					CONTROL_TIMEOUT_MS,
					`${this.displayName} /models request`
				);
			} catch (e) {
				await engaged?.response.body?.cancel().catch(() => {});
				const msg = e instanceof Error ? e.message : String(e);
				throw new Error(`Cannot reach ${this.displayName} at ${typed} (${msg})`);
			}
			if (response.ok) {
				const body = await readBodyCapped(response, MAX_CONTROL_BODY_BYTES, `${this.displayName} /models response`);
				let list: unknown;
				try {
					list = (JSON.parse(body) as { data?: unknown } | null)?.data;
				} catch {
					list = undefined;
				}
				if (Array.isArray(list)) {
					const found = this.answeredBase(base, response);
					this.resolvedBases.set(typed, found);
					await engaged?.response.body?.cancel().catch(() => {});
					return {
						kind: 'api',
						base: found,
						models: list.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
					};
				}
				// 200, but not a model list: a web UI or another service answered here.
				answered ??= base;
				continue;
			}
			if (response.status === 404 && probing) {
				await response.body?.cancel().catch(() => {});
				continue;
			}
			if (engaged) await response.body?.cancel().catch(() => {});
			else engaged = { base, response };
		}
		if (engaged) return { kind: 'engaged', base: engaged.base, response: engaged.response };
		if (pinned) {
			// The pinned base no longer serves the API, so forget it and walk everything.
			this.resolvedBases.delete(typed);
			return this.probeModels(typed, headers, query);
		}
		return { kind: 'none', message: this.noApiMessage(candidates, answered, probing) };
	}

	/** The base that actually answered: derived from the response's final URL when
	 *  redirects moved the request (http→https, root→/v1), else the requested base.
	 *  The check runs on the parsed pathname: a bare endsWith could match inside a
	 *  query string and slice a base that never existed. */
	private answeredBase(requested: string, response: Response): string {
		const final = response.url;
		if (!final || final === `${requested}/models`) return requested;
		try {
			const parsed = new URL(final);
			if (parsed.search || parsed.hash || !parsed.pathname.endsWith('/models')) return requested;
		} catch {
			return requested;
		}
		return final.slice(0, -'/models'.length).replace(/\/+$/, '');
	}

	/** Human message for "nothing served a model list", naming every URL tried. */
	private noApiMessage(candidates: string[], answered: string | null, probing: boolean): string {
		if (!probing) {
			return `${this.displayName} returned an unexpected /models response from ${candidates[0]}`;
		}
		const seen = answered
			? ` ${answered} answered, but not with a model list, which looks like a web UI or another service.`
			: '';
		return `${this.displayName}: no OpenAI-compatible /models endpoint at ${candidates.join(' or ')}.${seen} If the API is mounted somewhere else, enter its full base URL.`;
	}

	private completionFinish(reason: unknown): Pick<LLMCompletionResult, 'finishReason' | 'error'> {
		switch (reason) {
			case 'stop':
			case 'length':
				return { finishReason: reason };
			case 'content_filter':
				return {
					finishReason: 'error',
					error: `${this.displayName}: generation stopped because of the provider's content filter (finish_reason: content_filter).`
				};
			case 'tool_calls':
			case 'function_call':
				return {
					finishReason: 'error',
					error: `${this.displayName}: the model requested a tool call. This chat supports text replies (finish_reason: ${reason}).`
				};
			case 'error':
				return {
					finishReason: 'error',
					error: `${this.displayName} reported a generation error without further details (finish_reason: error).`
				};
			default:
				return {
					finishReason: 'error',
					error: typeof reason === 'string' && reason.trim()
						? `${this.displayName}: generation ended with finish_reason: ${reason.slice(0, 120)}.`
						: `${this.displayName}: the completion did not include a finish_reason.`
				};
		}
	}

	/** Some gateways return an error object with HTTP 200, including in SSE events. */
	private responseError(parsed: Record<string, unknown> | null): string | null {
		const err = parsed?.error;
		if (typeof err === 'string') return this.toErrorString(err);
		if (!err || typeof err !== 'object') return null;
		const e = err as Record<string, unknown>;
		const metadata = e.metadata as Record<string, unknown> | undefined;
		const raw = this.unwrapRaw(metadata?.raw);
		let msg = this.toErrorString(e.message) ?? raw ?? this.toErrorString(e) ?? 'provider error';
		// OpenRouter masks upstream failures behind a generic "Provider returned error";
		// the real reason lives in metadata.raw, so prefer it over the mask.
		if (raw && /provider returned error/i.test(msg)) msg = raw;
		const provider = this.toErrorString(metadata?.provider_name);
		const code = typeof e.code === 'string' || typeof e.code === 'number' ? e.code : this.toErrorString(e.type);
		return `${provider ? `${provider}: ` : ''}${msg}${code != null ? ` (${code})` : ''}`;
	}

	private async extractErrorMessage(response: Response): Promise<string> {
		const text = await readBodyCapped(response, MAX_ERROR_BODY_BYTES, `${this.displayName} error response`).catch(
			() => ''
		);
		const status = `HTTP ${response.status}`;
		try {
			const body = JSON.parse(text);
			const message = this.responseError(body)
				?? this.responseError(body?.detail)
				?? this.toErrorString(body?.message)
				?? this.toErrorString(body?.detail);
			if (message) return `${status}: ${message}`;
		} catch { /* not JSON */ }
		if (text && !text.trimStart().startsWith('<')) return `${status}: ${text.slice(0, 300)}`;
		return `${status}: ${this.httpStatusMessage(response.status)}`;
	}

	// OpenRouter's metadata.raw is often a JSON-encoded upstream error body; unwrap it to the
	// human message inside rather than surfacing the raw JSON string.
	private unwrapRaw(val: unknown): string | null {
		const s = this.toErrorString(val);
		if (!s) return null;
		const trimmed = s.trim();
		if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
			try {
				const parsed = JSON.parse(trimmed);
				return this.toErrorString(parsed?.error?.message)
					?? this.toErrorString(parsed?.error)
					?? this.toErrorString(parsed?.message)
					?? this.toErrorString(parsed)
					?? trimmed.slice(0, 300);
			} catch { /* not JSON after all */ }
		}
		return s.slice(0, 300);
	}

	// Safely extract a human-readable string from an error field that could be a string, object, or array.
	private toErrorString(val: unknown): string | null {
		if (val == null) return null;
		if (typeof val === 'string') return val || null;
		if (Array.isArray(val)) {
			const first = val[0];
			const msg = typeof first === 'string' ? first : first?.msg ?? first?.message;
			return typeof msg === 'string' ? msg : null;
		}
		if (typeof val === 'object') {
			const obj = val as Record<string, unknown>;
			if (typeof obj.message === 'string' && obj.message) return obj.message;
			if (typeof obj.msg === 'string' && obj.msg) return obj.msg;
		}
		return null;
	}

	private httpStatusMessage(status: number): string {
		switch (status) {
			case 400: return 'Invalid request format or parameters';
			case 401: return 'Invalid or missing API key';
			case 402: return 'Insufficient credits';
			case 403: return 'API key lacks required permissions';
			case 404: return 'Model or endpoint not found';
			case 429: return 'Rate limited, try again shortly';
			case 500: return 'Server error, try again later';
			case 503: return 'Service temporarily unavailable';
			default: return 'The API returned an error';
		}
	}
}
