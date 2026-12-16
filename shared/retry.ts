/**
 * Automatic retry of a completion request the provider refused before it produced anything
 * (an HTTP 503 at the start of the call). The count is the user's own, with no ceiling: Stop
 * ends the wait whenever they have had enough. Shared by the editor and the server, so both
 * read a stored or hand-sent value the same way.
 */

/** What a connection asks for until its owner types another number. */
export const DEFAULT_RETRY_ATTEMPTS = 3;

/** Whatever was stored or received, as a whole number of retries, 0 (off) or more. */
export function normalizeRetryAttempts(raw: unknown): number {
	return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
}
