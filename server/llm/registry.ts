/**
 * Server-side LLM registry. API keys live here and never reach the client.
 * Credentials are loaded fresh from the database before each operation so that
 * updates made through the settings UI take effect immediately.
 *
 * Most providers speak the OpenAI-compatible /chat/completions + /models
 * surface and run on the generic OpenAICompatibleProvider; a profile that
 * declares createProvider (Anthropic's native Messages API) brings its own
 * implementation instead. Either way, one profile file + one line in
 * providers/index.ts is the whole registration.
 */
import { whileGenerating } from '../host-activity';
import { createHash } from 'node:crypto';
import type {
	LLMCompletionOptions,
	LLMCompletionResult,
	ModelInfo,
	ModelEndpoint,
	ProviderAccount,
	ProviderName
} from './types';
import { OpenAICompatibleProvider } from './openai-compatible';
import { PROVIDER_PROFILES } from './providers';
import type { CachingPolicy, ChatProvider, MediaPolicy, ParamPolicy, ProfileReasoning } from './providers/types';
import { supportsVertexFlexModel } from '../../shared/vertex';
import { serverDb } from '../db';
import { vertexai } from './providers/vertexai';
import { vertexAccessToken, vertexBaseUrl, vertexModelId } from './vertex-auth';
import { listVertexModels } from './vertex-models';
import { openVertexServiceAccount } from '../vertex-credentials';
import { CONTROL_TIMEOUT_MS } from './net';
import { vertexNativeBody } from './vertex-native-body';
import { completeVertexNative } from './vertex-native';

/**
 * OpenRouter routing a connection owns (camelCase). It rides each request from
 * the client and we translate it here to OpenRouter's snake_case `provider`
 * body field. The camelCase→snake_case boundary stays server-side.
 */
export interface RoutingConfig {
	order?: string[];
	only?: string[];
	allowFallbacks?: boolean;
	sort?: 'price' | 'throughput' | 'latency';
	maxPrice?: { prompt?: number; completion?: number };
	quantizations?: string[];
	dataCollection?: 'allow' | 'deny';
	zdr?: boolean;
	requireParameters?: boolean;
	ignore?: string[];
}

/** Translate a stored RoutingConfig into OpenRouter's `provider` object, or undefined if it carries nothing. */
function toProviderField(c: RoutingConfig): Record<string, unknown> | undefined {
	const p: Record<string, unknown> = {};
	if (c.order?.length) p.order = c.order;
	if (c.only?.length) p.only = c.only;
	if (c.ignore?.length) p.ignore = c.ignore;
	if (c.allowFallbacks === false) p.allow_fallbacks = false;
	if (c.requireParameters) p.require_parameters = true;
	if (c.sort) p.sort = c.sort;
	if (c.quantizations?.length) p.quantizations = c.quantizations;
	if (c.dataCollection === 'deny') p.data_collection = 'deny';
	if (c.zdr) p.zdr = true;
	if (c.maxPrice && (c.maxPrice.prompt != null || c.maxPrice.completion != null)) {
		const mp: Record<string, number> = {};
		if (c.maxPrice.prompt != null) mp.prompt = c.maxPrice.prompt;
		if (c.maxPrice.completion != null) mp.completion = c.maxPrice.completion;
		p.max_price = mp;
	}
	return Object.keys(p).length ? p : undefined;
}

/** Translate a connection's routing to the OpenRouter `provider` field (openrouter only). */
function routingFor(name: ProviderName, routing: RoutingConfig | null | undefined): Record<string, unknown> | undefined {
	if (name !== 'openrouter' || !routing) return undefined;
	return toProviderField(routing);
}

const providers = Object.fromEntries(
	PROVIDER_PROFILES.map((profile) => [
		profile.name,
		profile.createProvider ? profile.createProvider(profile) : new OpenAICompatibleProvider(profile)
	])
) as Record<ProviderName, ChatProvider>;

function connectionCredentials(connectionId: string) {
	return serverDb.getConnectionCredentials(connectionId) as { apiKey: string; baseUrl: string | null } | null;
}

function configure(connectionId: string, name: ProviderName, creds = connectionCredentials(connectionId)): ChatProvider {
	const provider = providers[name];
	provider.configure({
		apiKey: creds?.apiKey ?? '',
		baseUrl: creds?.baseUrl ?? undefined
	});
	return provider;
}

const NANOGPT_CATALOG_TTL_MS = 60 * 60_000;
const MAX_NANOGPT_CATALOGS = 32;
interface NanoGptCatalog {
	fingerprint: string;
	result?: { models: ModelInfo[]; expiresAt: number };
	pending?: Promise<ModelInfo[]>;
}
const nanoGptCatalogs = new Map<string, NanoGptCatalog>();

async function fetchNanoGptModels(connectionId: string, refresh: boolean): Promise<ModelInfo[]> {
	const credentials = connectionCredentials(connectionId);
	const provider = configure(connectionId, 'nanogpt', credentials);
	if (!credentials?.apiKey) {
		nanoGptCatalogs.delete(connectionId);
		return provider.fetchAvailableModels();
	}
	const fingerprint = createHash('sha256').update(JSON.stringify([credentials.apiKey, credentials.baseUrl])).digest('hex');
	let entry = nanoGptCatalogs.get(connectionId);
	if (entry?.fingerprint !== fingerprint) {
		nanoGptCatalogs.delete(connectionId);
		if (nanoGptCatalogs.size >= MAX_NANOGPT_CATALOGS) nanoGptCatalogs.delete(nanoGptCatalogs.keys().next().value!);
		entry = { fingerprint };
		nanoGptCatalogs.set(connectionId, entry);
	}
	if (entry.pending) return entry.pending;
	if (!refresh && entry.result && entry.result.expiresAt > Date.now()) return entry.result.models;
	const target = entry;
	target.result = undefined;
	target.pending = provider.fetchAvailableModels().then(models => {
		target.result = { models, expiresAt: Date.now() + NANOGPT_CATALOG_TTL_MS };
		return models;
	}).finally(() => { target.pending = undefined; });
	return target.pending;
}

async function vertexRequestCredentials(sealed: string, signal?: AbortSignal) {
	if (!sealed) throw new Error('Upload a Vertex AI service account JSON in Connections.');
	const account = openVertexServiceAccount(sealed);
	const accessToken = await vertexAccessToken(account, sealed, signal);
	return { accessToken, projectId: account.projectId };
}

async function completeVertex(connectionId: string, options: LLMCompletionOptions): Promise<LLMCompletionResult> {
	const model = vertexModelId(options.model);
	const { location, serviceTier, sealed } = serverDb.vertexCredential(connectionId);
	if (serviceTier === 'flex') {
		if (location !== 'global') throw new Error('Vertex AI Flex requires the global region.');
		if (!supportsVertexFlexModel(model)) throw new Error('Choose a Vertex AI model that supports Flex, such as gemini-3.8-flash.');
	}
	const nativeBody = vertexNativeBody(model, options);
	if (serviceTier === 'flex' && !nativeBody) throw new Error('Vertex AI Flex requires a Custom Body compatible with Gemini’s native API.');
	const { accessToken, projectId } = await vertexRequestCredentials(sealed, options.signal);
	if (nativeBody) return completeVertexNative(projectId, location, model, accessToken, nativeBody, options, serviceTier);
	// Token exchange is asynchronous. Bind the result to this request's saved region and project.
	const provider = new OpenAICompatibleProvider(vertexai);
	provider.configure({ apiKey: accessToken, baseUrl: vertexBaseUrl(projectId, location) });
	return provider.complete({ ...options, model });
}

export function isProvider(name: string): name is ProviderName {
	return name in providers;
}

export interface ProviderMetadata {
	name: string;
	displayName: string;
	availableModels: string[];
	requiresApiKey: boolean;
	baseUrlEditable: boolean;
	defaultBaseUrl: string;
	/** Sampling-param support policy that drives the generation UI. */
	paramPolicy: ParamPolicy;
	/** Per-model provider routing panel (OpenRouter). */
	routing: boolean;
	/** service_tier field is honoured. */
	serviceTier: boolean;
	/** An account/balance snapshot is available (drives the connection ledger). */
	account: boolean;
	/** Reasoning controls the API documents (null = none; controls stay hidden), or
	 *  'declared' when the connection names the dialect (BYO). */
	reasoning: ProfileReasoning | null;
	/** Inline-image support (null = the API takes no image content parts). */
	media: MediaPolicy | null;
	/** `verbosity` support: true provider-wide, 'reported' per model, false = hidden. */
	verbosity: boolean | 'reported';
	/** Prompt-caching nature (null = no caching we can drive or report). */
	caching: CachingPolicy | null;
	/** Start-of-call refusals (503) can be retried automatically on request. */
	retry: boolean;
}

/**
 * Static metadata the client needs to render UI without holding any keys.
 * Read from the PROFILES (not the provider instances) so the profile file
 * stays the single source of truth for capabilities: a native provider can't
 * shadow or drift from what its profile declares.
 */
export function providerMetadata(): Record<ProviderName, ProviderMetadata> {
	const out = {} as Record<ProviderName, ProviderMetadata>;
	for (const profile of PROVIDER_PROFILES) {
		const name = profile.name as ProviderName;
		out[name] = {
			name: profile.name,
			displayName: profile.displayName,
			availableModels: [...providers[name].availableModels],
			requiresApiKey: profile.requiresApiKey,
			baseUrlEditable: profile.baseUrlEditable,
			defaultBaseUrl: profile.defaultBaseUrl,
			paramPolicy: profile.paramPolicy ?? 'base-only',
			routing: profile.routing ?? false,
			serviceTier: profile.serviceTier ?? false,
			account: !!profile.fetchAccount,
			reasoning: profile.reasoning ?? null,
			media: profile.media ?? null,
			verbosity: profile.verbosity ?? false,
			caching: profile.caching ?? null,
			retry: !!profile.retry
		};
	}
	return out;
}

export async function complete(
	connectionId: string,
	name: ProviderName,
	options: LLMCompletionOptions & { routing?: RoutingConfig | null }
): Promise<LLMCompletionResult> {
	const { routing, ...rest } = options;
	return whileGenerating(async () => {
		if (name === 'vertexai') return completeVertex(connectionId, rest);
		return configure(connectionId, name).complete({ ...rest, providerRouting: routingFor(name, routing) });
	});
}

export async function validateCredentials(connectionId: string, name: ProviderName, model?: string, signal?: AbortSignal): Promise<boolean> {
	if (name === 'vertexai') {
		const timeout = AbortSignal.timeout(CONTROL_TIMEOUT_MS);
		const result = await completeVertex(connectionId, {
			model: model ?? '', messages: [{ role: 'user', content: 'Reply with OK.' }], maxTokens: 16,
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout
		});
		if (result.finishReason === 'error') throw new Error(result.error ?? 'Vertex AI could not generate a test reply.');
		return true;
	}
	return configure(connectionId, name).validateCredentials();
}

export async function fetchAvailableModels(connectionId: string, name: ProviderName, signal?: AbortSignal, refresh = false): Promise<ModelInfo[]> {
	if (name === 'vertexai') {
		const timeout = AbortSignal.timeout(CONTROL_TIMEOUT_MS);
		const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
		const { sealed, location } = serverDb.vertexCredential(connectionId);
		const { accessToken } = await vertexRequestCredentials(sealed, deadline);
		return listVertexModels(location, accessToken, deadline);
	}
	if (name === 'nanogpt') return fetchNanoGptModels(connectionId, refresh);
	return configure(connectionId, name).fetchAvailableModels();
}

/**
 * For a bring-your-own endpoint, the base URL that answered when it differs from the
 * one the user typed (null otherwise). Read after a model fetch has resolved it; the
 * connection editor shows it so the correction is visible rather than silent.
 */
export function resolvedBaseUrl(connectionId: string, name: ProviderName): string | null {
	return configure(connectionId, name).resolvedBaseUrl?.() ?? null;
}

/** Provider endpoints serving a model (profile hook; [] when the provider has none). */
export async function fetchModelEndpoints(connectionId: string, name: ProviderName, model: string): Promise<ModelEndpoint[]> {
	return configure(connectionId, name).fetchModelEndpoints(model);
}

/** Account snapshot for the configured key (profile hook; null when the provider has none). */
export async function fetchAccount(connectionId: string, name: ProviderName): Promise<ProviderAccount | null> {
	return configure(connectionId, name).fetchAccountInfo();
}
