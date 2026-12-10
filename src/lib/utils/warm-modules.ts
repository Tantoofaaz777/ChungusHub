/**
 * Fetch lazy modules ahead of use, one at a time, once the app has settled.
 *
 * The phone client loads the app from the server, so a panel's code arrives over the
 * network the first time it opens, and again after every update (the service worker keeps
 * one cache per build). On a slow link that is a wait of seconds on a tap. Warming them in
 * the background keeps the boot as small as it is while taking that wait off the tap: by the
 * time the reader reaches a panel, its code is in the cache and already evaluated.
 *
 * One at a time, so the warm-up never competes with the chat's own requests for the link,
 * and a loader that fails is skipped: its panel retries for itself when opened.
 */
export function warmModules(
	loaders: readonly (() => Promise<unknown>)[],
	idle: (run: () => void) => void = whenIdle
): () => void {
	let stopped = false;
	idle(async () => {
		for (const load of loaders) {
			if (stopped) return;
			try { await load(); } catch { /* the panel's own load reports it */ }
		}
	});
	return () => { stopped = true; };
}

/** After the first paint has had its turn: idle time where the browser offers it, else a beat. */
function whenIdle(run: () => void): void {
	if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 4000 });
	else setTimeout(run, 1500);
}
