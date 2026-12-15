/**
 * Automatic retry of a completion request the provider refused before it produced anything
 * (an HTTP 503 at the start of the call). Shared by the editor (what it offers) and the
 * server (what it will honour), so a stored or hand-sent value can never exceed the cap.
 */

/** Most extra attempts a connection may ask for, on top of the first request. */
export const MAX_RETRY_ATTEMPTS = 5;

/** The choices the editor offers; 0 = off. Every value is within MAX_RETRY_ATTEMPTS. */
export const RETRY_ATTEMPT_CHOICES = [0, 1, 2, 3, 5] as const;

/** Whatever was stored or received, as a whole number of retries in 0..MAX_RETRY_ATTEMPTS. */
export function normalizeRetryAttempts(raw: unknown): number {
	const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
	return Math.min(MAX_RETRY_ATTEMPTS, Math.max(0, n));
}
