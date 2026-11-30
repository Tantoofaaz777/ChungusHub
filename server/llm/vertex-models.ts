import type { VertexLocation } from '../../shared/vertex';
import { CONTROL_TIMEOUT_MS, MAX_CONTROL_BODY_BYTES, readJsonCapped, timedFetch } from './net';
import type { ModelInfo } from './types';
import { VERTEX_GEMINI_ID, vertexOrigin } from './vertex-auth';

const PUBLISHER_PATH = 'publishers/google/models';

interface PublisherModelPage {
	publisherModels?: ({ name?: unknown } | null)[];
	nextPageToken?: unknown;
}

export async function listVertexModels(location: VertexLocation, token: string, signal: AbortSignal): Promise<ModelInfo[]> {
	const url = new URL(`/v1beta1/${PUBLISHER_PATH}`, vertexOrigin(location));
	url.searchParams.set('pageSize', '100');
	const ids = new Set<string>();
	const visitedTokens = new Set<string>();
	for (;;) {
		const response = await timedFetch(url.href, {
			headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal
		}, CONTROL_TIMEOUT_MS, 'Vertex AI model catalog');
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new Error(`Could not load the Vertex AI model catalog (${response.status}).`);
		}
		const page = await readJsonCapped(response, MAX_CONTROL_BODY_BYTES, 'Vertex AI model catalog') as PublisherModelPage | null;
		if (!page || typeof page !== 'object' || Array.isArray(page) ||
			(page.publisherModels !== undefined && !Array.isArray(page.publisherModels))) {
			throw new Error('Vertex AI returned an invalid model catalog.');
		}
		for (const entry of page.publisherModels ?? []) {
			if (typeof entry?.name !== 'string' || !entry.name.startsWith(`${PUBLISHER_PATH}/`)) continue;
			const [id] = entry.name.slice(PUBLISHER_PATH.length + 1).split('@', 1);
			if (VERTEX_GEMINI_ID.test(id) && !/-(?:embedding|tts|live|native-audio)(?:-|$)/.test(id)) ids.add(id);
		}
		const next = page.nextPageToken;
		if (typeof next !== 'string' || !next) break;
		if (visitedTokens.has(next)) throw new Error('Vertex AI repeated a model catalog page.');
		visitedTokens.add(next);
		url.searchParams.set('pageToken', next);
	}
	return [...ids].map(id => ({ id }));
}
