import { createHash, sign } from 'node:crypto';
import type { VertexLocation } from '../../shared/vertex';
import { VERTEX_TOKEN_URL, type VertexServiceAccount } from '../vertex-credentials';
import { CONTROL_TIMEOUT_MS, readJsonCapped, timedFetch } from './net';

export function vertexOrigin(location: VertexLocation): string {
	return location === 'global' ? 'https://aiplatform.googleapis.com' : `https://${location}-aiplatform.googleapis.com`;
}

export function vertexBaseUrl(projectId: string, location: VertexLocation): string {
	return `${vertexOrigin(location)}/v1/projects/${projectId}/locations/${location}/endpoints/openapi`;
}

export const VERTEX_GEMINI_ID = /^gemini-[a-z0-9][a-z0-9._-]{0,126}$/;

export function vertexModelId(value: unknown): string {
	const model = typeof value === 'string' ? value.trim().replace(/^google\//, '') : '';
	if (!VERTEX_GEMINI_ID.test(model)) {
		throw new Error('Enter a Gemini model ID for Vertex AI.');
	}
	return `google/${model}`;
}

interface Token { value: string; expiresAt: number }
interface TokenEntry { token?: Token; refresh?: Promise<Token> }
const tokenCache = new Map<string, TokenEntry>();
const REFRESH_MARGIN_MS = 60_000;

async function requestToken(account: VertexServiceAccount): Promise<Token> {
	const now = Math.floor(Date.now() / 1000);
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
	const assertion = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
		iss: account.clientEmail,
		scope: 'https://www.googleapis.com/auth/cloud-platform',
		aud: VERTEX_TOKEN_URL,
		iat: now,
		exp: now + 3600
	})}`;
	const signature = sign('RSA-SHA256', Buffer.from(assertion), account.privateKey).toString('base64url');
	const response = await timedFetch(VERTEX_TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${assertion}.${signature}` }),
		redirect: 'error',
		signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS)
	}, CONTROL_TIMEOUT_MS, 'Vertex AI authentication');
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`Google could not issue a Vertex AI access token (${response.status}). Check the service account key and the server clock.`);
	}
	const data = await readJsonCapped(response, 64 * 1024, 'Vertex AI authentication response') as { access_token?: unknown; expires_in?: unknown } | null;
	if (typeof data?.access_token !== 'string' || !data.access_token || typeof data.expires_in !== 'number' ||
		!Number.isFinite(data.expires_in) || data.expires_in <= 0) {
		throw new Error('Google returned an invalid Vertex AI access token response.');
	}
	return { value: data.access_token, expiresAt: now * 1000 + data.expires_in * 1000 };
}

export async function vertexAccessToken(account: VertexServiceAccount, sealed: string, signal?: AbortSignal): Promise<string> {
	signal?.throwIfAborted();
	const key = createHash('sha256').update(sealed).digest('hex');
	let entry = tokenCache.get(key);
	if (!entry) {
		if (tokenCache.size >= 128) tokenCache.delete(tokenCache.keys().next().value!);
		entry = {};
		tokenCache.set(key, entry);
	}
	if (entry.token && entry.token.expiresAt > Date.now() + REFRESH_MARGIN_MS) return entry.token.value;
	const target = entry;
	const refresh = target.refresh ??= requestToken(account).then(token => target.token = token).finally(() => { target.refresh = undefined; });
	if (!signal) return (await refresh).value;

	// A cancelled generation releases its wait without cancelling a refresh shared by another chat.
	let abort = () => {};
	const aborted = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) abort();
	});
	try { return (await Promise.race([refresh, aborted])).value; }
	finally { signal.removeEventListener('abort', abort); }
}
