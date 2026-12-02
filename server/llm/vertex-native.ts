import type { VertexLocation, VertexServiceTier } from '../../shared/vertex';
import { createInlineReasoningParser, stripResidualMarkers } from './inline-reasoning';
import { COMPLETION_START_BACKSTOP_MS, MAX_COMPLETION_BODY_BYTES, MAX_ERROR_BODY_BYTES, readJsonCapped, sseData, timedFetch } from './net';
import type { LLMCompletionOptions, LLMCompletionResult } from './types';
import { vertexOrigin } from './vertex-auth';

interface GeminiResponse {
	modelVersion?: string;
	error?: { message?: string };
	promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
	candidates?: { finishReason?: string; finishMessage?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
	usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number;
		totalTokenCount?: number; cachedContentTokenCount?: number; trafficType?: string };
}

const PROVIDER = 'vertexai';
const DISPLAY_NAME = 'Google Vertex AI';

/** The native API transports thought summaries as typed parts in both response modes. */
export async function completeVertexNative(
	projectId: string, location: VertexLocation, model: string, token: string,
	body: Record<string, unknown>, options: LLMCompletionOptions, serviceTier: VertexServiceTier
): Promise<LLMCompletionResult> {
	const streaming = !!options.onToken;
	const method = streaming ? 'streamGenerateContent?alt=sse' : 'generateContent';
	const endpoint = `${vertexOrigin(location)}/v1/projects/${projectId}/locations/${location}/publishers/${model.replace('/', '/models/')}:${method}`;
	const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
	if (serviceTier === 'flex') {
		headers['X-Vertex-AI-LLM-Request-Type'] = 'shared';
		headers['X-Vertex-AI-LLM-Shared-Request-Type'] = 'flex';
		headers['X-Server-Timeout'] = '600';
		options.onServiceTier?.('requested', serviceTier);
	}
	const response = await timedFetch(endpoint, {
		method: 'POST', headers,
		body: JSON.stringify(body), signal: options.signal, redirect: 'error'
	}, COMPLETION_START_BACKSTOP_MS, `${DISPLAY_NAME} completion`);
	if (!response.ok) {
		const data = await readJsonCapped(response, MAX_ERROR_BODY_BYTES, `${DISPLAY_NAME} error`).catch(() => undefined) as GeminiResponse | undefined;
		throw new Error(`${DISPLAY_NAME} HTTP ${response.status}${data?.error?.message ? `: ${data.error.message}` : ''}`);
	}

	let content = '';
	let thinking = '';
	let modelVersion = model;
	let usageMetadata: NonNullable<GeminiResponse['usageMetadata']> = {};
	let finishReason: LLMCompletionResult['finishReason'] = 'stop';
	let finishReceived = false;
	let error: string | undefined;
	const emitContent = (text: string) => { content += text; options.onToken?.(text); };
	const emitThinking = (text: string) => { thinking += text; options.onThinkingToken?.(text); };
	const parser = options.tuning?.parseInlineReasoning === false ? null : createInlineReasoningParser({ onContent: emitContent, onThinking: emitThinking });

	function consume(data: GeminiResponse) {
		if (data.error?.message) throw new Error(`${DISPLAY_NAME}: ${data.error.message}`);
		const candidate = data.candidates?.[0];
		const reason = candidate?.finishReason;
		const block = data.promptFeedback?.blockReason;
		if (block && block !== 'BLOCK_REASON_UNSPECIFIED') {
			finishReason = 'error';
			finishReceived = true;
			error = data.promptFeedback?.blockReasonMessage || `${DISPLAY_NAME} blocked the prompt (${block}).`;
		} else if (reason && reason !== 'FINISH_REASON_UNSPECIFIED') {
			finishReceived = true;
			if (reason === 'MAX_TOKENS' || reason === 'CONTINUATION') finishReason = 'length';
			else if (reason !== 'STOP') {
				finishReason = 'error';
				error = candidate?.finishMessage || `${DISPLAY_NAME} stopped the completion (${reason}).`;
			}
		}
		for (const part of candidate?.content?.parts ?? []) {
			if (!part.text) continue;
			if (part.thought === true) emitThinking(part.text);
			else if (parser) parser.push(part.text);
			else emitContent(part.text);
		}
		if (data.modelVersion) modelVersion = data.modelVersion;
		if (data.usageMetadata) {
			usageMetadata = { ...usageMetadata, ...data.usageMetadata };
			const tier = data.usageMetadata.trafficType;
			if (typeof tier === 'string' && tier) options.onServiceTier?.('reported', tier);
		}
	}

	try {
		if (streaming) {
			for await (const data of sseData(response, `${DISPLAY_NAME} stream`)) {
				if (data !== '[DONE]') consume(JSON.parse(data) as GeminiResponse);
			}
		} else consume(await readJsonCapped(response, MAX_COMPLETION_BODY_BYTES, `${DISPLAY_NAME} completion response`) as GeminiResponse);
	} catch (cause) {
		if (!streaming || !options.signal?.aborted) throw cause;
		finishReason = 'cancelled';
	}
	parser?.flush();
	if (!finishReceived && !content.trim() && finishReason !== 'cancelled') {
		throw new Error(`${DISPLAY_NAME} returned no reply and no finish reason.`);
	}
	if (serviceTier === 'flex' && !error && finishReason !== 'cancelled' && usageMetadata.trafficType && usageMetadata.trafficType !== 'ON_DEMAND_FLEX') {
		finishReason = 'error';
		error = `${DISPLAY_NAME} reported ${usageMetadata.trafficType} for this Flex request. Check the traffic tier in Google Cloud.`;
	}
	const promptTokens = usageMetadata.promptTokenCount ?? 0;
	const completionTokens = (usageMetadata.candidatesTokenCount ?? 0) + (usageMetadata.thoughtsTokenCount ?? 0);
	return {
		content: content.trim(), thinking: stripResidualMarkers(thinking) || null, finishReason, error, model: modelVersion, provider: PROVIDER,
		usage: { promptTokens, completionTokens, totalTokens: usageMetadata.totalTokenCount ?? promptTokens + completionTokens,
			cachedTokens: usageMetadata.cachedContentTokenCount }
	};
}
