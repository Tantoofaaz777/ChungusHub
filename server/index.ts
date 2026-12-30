/**
 * ChungusHub self-hosted server (Bun).
 *
 * One process: serves the built PWA, exposes the DB/files/LLM API over HTTP,
 * and runs a WebSocket for live cross-device sync and LLM token streaming.
 */
// Must run before imports that open the database or create the data directory.
import './require-runtime';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { serveStaticAsset } from './static';
import { fromHostApp } from './host-app';
import { announceReply } from './host-activity';
import { FontLibrary } from './fonts';
import { parseReasoningRetention } from '../shared/reasoning-retention';
import { renderUnlockPage } from './unlock-page';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { ServerWebSocket } from 'bun';
import { ALLOWED_HOSTNAMES, CLIENT_DIR, CONFIG_ISSUES, CONFIG_NOTICES, CONFIG_OVERRIDES, CONFIG_PATH, DATA_DIR, HOST, IS_COMPILED, OPEN_BROWSER, PORT, SECURITY_PATH, ensureConfigFile, ensureDirs, type ImageCategory } from './config';
import { claimDataDir, type RunningInstance } from './instance-lock';
import {
	allowIp,
	isAllowed,
	isLoopback,
	listAllowed,
	listDenied,
	normalizeIp,
	recordDenied,
	revokeIp,
	watchAllowlistFile
} from './access';
import * as security from './security';
import { installInfo } from './about';
import { randomUUID } from 'node:crypto';
import { LATEST_SCHEMA_VERSION, MUTATION_SCOPES, OPTIMIZE_INTERVAL_MS, callDbMethod, schemaVersionOnDisk, hasLegacyConversationsOnDisk, serverDb } from './db';
import type { SyncScope } from '../shared/sync';
import { isGenerationCommit, isContinuationCommit, type GenerationCommit, type ContinuationCommit, type ContinuationBase } from '../shared/generation';
import { applyResponseRegex, normalizeRegexRules } from '../src/lib/utils/regex-rules';
import { CONVERSATION_PROTOCOL } from '../shared/conversation';
import type { PromptLogServiceTier } from '../shared/prompt-log';
import { ConversationRecoveryError } from './conversation-storage';
import { runBootSweeps } from './boot-sweeps';
import { wipeData } from './wipe';
import { backupService } from './backup/service';
import { JOB_ENV, runJobChild } from './backup/job';
import { assertBackupDirUsable, journalPath } from './backup/paths';
import { patchManifest, readManifest } from './backup/manifest';
import { cancelPendingRestore, readJournal, resumeInterruptedRestore } from './backup/restore';
import { ensureBackupStoreMarkers, sweepAbandonedSnapshots } from './backup/snapshot';
import { sweepPortableTemps, takePreparedExport } from './backup/portable';
import { restoreBlockedReason } from '../shared/backups';
import {
	copyImage,
	deleteDraft,
	deleteImage,
	deletePreset,
	imageContentType,
	listBackgrounds,
	listDrafts,
	listPresets,
	listStoredImages,
	resolveImageFile,
	saveDraft,
	saveImage,
	savePreset,
	saveThumbnail
} from './files';
import type { PresetFileData } from './files';
import { fromOurOwnHost, fromOurOwnOrigin, isKnownHost } from './same-origin';
import { requestClientIp } from './request-client';
import { downloadCardAsset } from './card-assets';
import { complete, fetchAccount, fetchAvailableModels, fetchModelEndpoints, isProvider, providerMetadata, resolvedBaseUrl, validateCredentials, type RoutingConfig } from './llm/registry';
import * as promptLog from './promptLog';
import { MAX_PROMPT_LOG_LIMIT, validPromptLogLimit } from '../shared/prompt-log';

const fontLibrary = new FontLibrary(DATA_DIR);

/** Stop with a reason, where the reader can read it. A portable build's console closes
 *  with the process, so it is held there, and only where there is a console to hold. */
function fatal(lines: string[]): never {
	console.error('');
	for (const line of lines) console.error(line ? `  ${line}` : '');
	console.error('');
	if (IS_COMPILED && process.stdin.isTTY) prompt('  Press Enter to close.');
	process.exit(1);
}

interface SocketData {
	clientId: string;
	/** Normalized client IP at upgrade time: presence for the settings UI's device dots. */
	ip: string | null;
}

const sockets = new Set<ServerWebSocket<SocketData>>();

/**
 * Every LLM generation in flight or waiting to be claimed, keyed by request id.
 *
 * Deliberately NOT per-socket state, and that is the whole point of the map. A phone that
 * backgrounds its browser has its socket torn down by the OS, and a generation bound to
 * that socket died with it: the answer was gone, and so was every token the reader had
 * already watched arrive, because the only copy of a streamed reply lives in the page that
 * asked for it until the call resolves. So a generation outlives its socket, keeps running
 * and keeps accumulating; `ws` is whoever is listening right now, null while nobody is, and
 * a page that comes back claims what it missed with `llm-attach`.
 *
 * A settled generation stays here for `CLAIM_WINDOW_MS`, because the socket looking open at
 * the moment the last frame was written proves nothing about a frozen tab having read it.
 * The window is what a returning page claims inside; past it the answer is dropped with a
 * line in the log rather than in silence.
 */
interface LiveGeneration {
	controller: AbortController;
	ws: ServerWebSocket<SocketData> | null;
	/** What has streamed so far, so a re-attach can be answered with the remainder alone. */
	content: string;
	thinking: string;
	/** Set once the call ended. For a call nobody commits, this is the only copy of the answer;
	 *  for one that does, `committedMessageId` names the row it already landed as. */
	settled:
		| { result: LlmCompletionResult; committedMessageId: string | null; spentSteeringIds: string[] }
		| { error: string }
		| null;
	/** Armed when the generation settles, cleared when the map entry goes. */
	dropTimer: ReturnType<typeof setTimeout> | null;
	/** Debug label ('chat', 'memory', …), for the line logged if the answer is dropped. */
	source: string;
	/** The chat this generation will write a turn into, for the single-flight rule below.
	 *  Null for every call that writes nothing. */
	commitChatId: string | null;
	/** When the request went out, for `handleLlmStatus`. Wall clock rather than the monotonic
	 *  one the timings use, because this number is answered to a client rather than measured:
	 *  the elapsed time is computed here and sent, so the two clocks never have to agree. */
	startedAt: number;
	/** True once a retry has gone out: `startedAt` then belongs to the latest attempt, and a
	 *  re-attaching page is told to restart its timer from it. */
	retried: boolean;
	/** The retry wait the provider is in right now, so a page that re-attaches mid-wait still
	 *  sees it. `until` is wall clock; the frame sends what is left of it. Null otherwise. */
	retry: { service: string; status: number; attempt: number; max: number; until: number } | null;
}
type LlmCompletionResult = Awaited<ReturnType<typeof complete>>;
const generations = new Map<string, LiveGeneration>();
/** How long an unclaimed answer is held. Long enough to cover a phone locked mid-reply,
 *  short enough that nothing accumulates on a server nobody is using. */
const CLAIM_WINDOW_MS = 10 * 60 * 1000;

/** Hand one frame to whoever is currently watching this generation, if anyone is. */
function emitGeneration(gen: LiveGeneration, frame: Record<string, unknown>): void {
	gen.ws?.send(JSON.stringify(frame));
}

/** The generation has ended. Hold the answer for the claim window rather than assuming the
 *  frame just written was read: the socket of a frozen tab looks open right up to the
 *  moment the OS tears it down. */
function settleGeneration(id: string, gen: LiveGeneration, settled: LiveGeneration['settled']): void {
	gen.settled = settled;
	// Dropped while it was still running (a restore claims the install and kills them all).
	// Holding its answer, or arming a timer to forget it, would both be for nobody.
	if (generations.get(id) !== gen) return;
	gen.dropTimer = setTimeout(() => {
		generations.delete(id);
		console.error(
			`[llm] dropped an unclaimed ${gen.source} answer after ${CLAIM_WINDOW_MS / 60000} minutes (request ${id}).`
		);
	}, CLAIM_WINDOW_MS);
}

/** Forget a generation and disarm whatever is still holding it. */
function dropGeneration(id: string): void {
	const gen = generations.get(id);
	if (!gen) return;
	if (gen.dropTimer) clearTimeout(gen.dropTimer);
	generations.delete(id);
}
// Sockets whose device currently has the debug panel enabled. Capture + broadcast of
// prompt logs only happens while at least one is listening, so an idle server pays nothing.
const debugSockets = new Set<ServerWebSocket<SocketData>>();

function anyDebug(): boolean {
	return debugSockets.size > 0;
}

/** Push one prompt-log change to every open debug panel. */
function broadcastPromptLog(event: promptLog.PromptLogEvent): void {
	const payload = JSON.stringify({ t: 'prompt-log', event });
	for (const ws of debugSockets) ws.send(payload);
}

/** Paused panels also need to remove entries aged out by another device. */
function broadcastPromptRetention(): void {
	const payload = JSON.stringify({ t: 'prompt-log', event: promptLog.retention() });
	for (const ws of sockets) ws.send(payload);
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'content-type': 'application/json', ...extraHeaders }
	});
}

/** Drop every live WebSocket. Run after a security setting tightens, so an app
 *  that is already open can't keep working on a connection it opened earlier.
 *  Its reconnect (and the next REST call) re-runs the gates. */
function kickAllSockets(reason = 'Security settings changed'): void {
	for (const ws of [...sockets]) ws.close(4001, reason);
}

/** Broadcast a sync hint to every connected client except the one that caused it.
 *  `SyncScope` (shared/sync.ts) is the vocabulary both ends share: a scope the client
 *  has no handler for cannot be spelled here. */
function broadcastSync(scope: SyncScope, originClientId: string | null): void {
	// Nearly every mutation in the app passes through here, which makes it where the backup
	// schedule learns that anything is owed a copy. Without it an idle machine writes an
	// identical copy of the same database every interval, forever. The backup scope itself is
	// excluded, or finishing a snapshot would immediately mark the next one as needed. The
	// paths that write without broadcasting mark themselves directly.
	if (scope !== 'backups') backupService.markChanged();
	const payload = JSON.stringify({ t: 'sync', scope });
	for (const ws of sockets) {
		if (originClientId && ws.data.clientId === originClientId) continue;
		ws.send(payload);
	}
}

// ===== Maintenance (restore) =====

/**
 * Set once a restore has been claimed. From then on this install is a waiting room: every
 * byte written would be discarded by the restore on the next launch, so nothing is accepted
 * and a navigation gets a page saying what to do. `retry` is true only while the state ends
 * on its own; a restore waits for a person, so its page does not pretend otherwise.
 * `cancellable` is true once the journal is the only thing armed, and puts a way out on the
 * page: until the relaunch runs the swap, withdrawing the claim destroys nothing.
 */
let maintenance: { headline: string; detail: string; retry: boolean; cancellable?: boolean } | null =
	null;

/**
 * Changes only when a restore replaced the data. Every client compares the value it booted
 * with each time it reconnects and reloads on a change, because the announcement cannot be
 * pushed: the process that took the decision is gone by the time it is true. It lives in the
 * settings table (written once, right after the boot that ran a swap) rather than in memory,
 * so a plain restart does not read as a restore and reload every open page for nothing.
 */
let dataEpoch = 0;

/**
 * Whether this data folder was last written by a newer build (set at boot, see below). Every
 * device is told, because the reader deciding whether to keep writing is not necessarily
 * sitting at the machine the server printed its warning on.
 */
let dataAhead = false;

/**
 * Stop taking work. Called the moment a restore is claimed rather than at the swap, because
 * the swap is a launch away: without this the reader could spend an hour writing into an
 * install that is already scheduled to be replaced.
 */
function quiesceForRestore(reason = 'Restoring a backup'): void {
	kickAllSockets(reason);
	// Generations outlive their socket, so the kick above leaves them running and holding
	// answers for a database that is about to be replaced. This is the one place they are
	// deliberately killed rather than detached.
	for (const [id, gen] of generations) {
		gen.controller.abort();
		dropGeneration(id);
	}
}

async function runRestore(id: string, manifestAt: number): Promise<void> {
	try {
		await backupService.restore(id, { quiesce: () => quiesceForRestore() });
		maintenance = {
			headline: 'Ready to restore',
			detail: `Close ChungusHub and start it again. It puts your data back to ${new Date(manifestAt).toLocaleString()} on the next launch, before anything else runs.`,
			retry: false,
			cancellable: true
		};
		console.log('');
		console.log('  A restore is queued. Stop ChungusHub and start it again to apply it.');
		console.log('');
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[backup] restore could not be prepared:', error);
		if (readJournal()) {
			// The marker landed and something after it did not. The next launch still does
			// the right thing, so say that rather than implying the app is usable.
			maintenance = {
				headline: 'Ready to restore',
				detail: `${message} Close ChungusHub and start it again to apply the restore.`,
				retry: false,
				cancellable: true
			};
			return;
		}
		// Nothing was claimed and nothing was touched: hand the app straight back.
		maintenance = null;
		lastRestoreError = message;
	}
}

/** Surfaced on the next `/api/backups` read, so a refusal that never reached a socket is
 *  still on the page when the reader comes back to it. */
let lastRestoreError: string | null = null;

/**
 * The names this install answers to beyond the ones that are its own by construction: this
 * machine's, plus whatever the settings file adds (`isKnownHost` holds the rest of the rule).
 * Read once, like every other value that decides how the socket behaves.
 */
const KNOWN_HOSTS: ReadonlySet<string> = new Set([hostname().toLowerCase(), ...ALLOWED_HOSTNAMES]);

// ===== Security headers =====

/**
 * Defense-in-depth for every HTML page we serve. The CSP's real job is privacy:
 * connect/img/font/media are pinned to this origin, so even if something ever
 * slipped past DOMPurify it could not phone content out to a third party.
 * 'unsafe-inline' script-src is required by the app.html polyfill and
 * SvelteKit's init snippet; ws://<host> keeps the sync socket working on
 * browsers that don't match same-origin WebSockets against 'self'.
 */
function htmlHeaders(host: string | null, extra?: Record<string, string>): Record<string, string> {
	const ws = host ? ` ws://${host} wss://${host}` : '';
	return {
		'content-type': 'text/html',
		'content-security-policy':
			`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; ` +
			`img-src 'self' data: blob:; font-src 'self'; connect-src 'self'${ws}; ` +
			`media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; ` +
			`base-uri 'self'; form-action 'self'; frame-ancestors 'self'`,
		'x-content-type-options': 'nosniff',
		'referrer-policy': 'no-referrer',
		...extra
	};
}

// ===== Static serving =====

/**
 * The file a `/files/…` request names, spelled the way this app stores a path: `/`-separated
 * on every platform, and with no way out of the folder it will be read from. `prefix` is the
 * route the caller already matched, and what is left of the path is what it asks for.
 *
 * **`node:path` is deliberately absent here.** A URL path is `/`-separated by definition, so
 * `normalize` does not tidy one up, it rewrites it into the HOST's separator, and files.ts
 * refuses a path in that spelling: the layout there reads a thumbnail's location out of the
 * path itself by looking for `/thumbnails/` inside it, and a backslash is an ordinary
 * character to that check. Every picture in the app is broken art on Windows alone. Traversal
 * is removed by dropping `..` outright rather than by resolving it, so nothing has to be
 * resolved for this to be safe.
 */
function requestedFilePath(pathname: string, prefix: string): string {
	return decodeURIComponent(pathname.slice(prefix.length))
		.replace(/\\/g, '/')
		.replace(/\.\./g, '');
}

/**
 * How a picture is handed back. This is the one route that serves bytes somebody uploaded,
 * from the origin that holds the session cookie, so each header answers a different way of
 * turning one of those files into a page on it: `nosniff` stops the browser from looking
 * inside a `.png` and deciding it is a document, the CSP leaves anything that still manages
 * to be one with no origin, no script and nothing to reach, and CORP keeps another site from
 * reading these at all. The type itself is whitelisted upstream (`imageContentType`).
 */
function imageHeaders(type: string, cacheControl = 'no-cache'): Record<string, string> {
	return {
		'content-type': type,
		'cache-control': cacheControl,
		'x-content-type-options': 'nosniff',
		'content-security-policy': "default-src 'none'; sandbox",
		'cross-origin-resource-policy': 'same-origin'
	};
}

function serveImage(pathname: string): Response {
	// pathname like /files/images/<category>/<file>, and what is under /files/ IS the stored
	// path: nothing is stripped and re-added. files.ts owns that layout, thumbnails included,
	// so a request for one that was never written is answered with the original beside it
	// (see `resolveImageFile`).
	// A path outside images/<category>/ is refused by files.ts with a throw, meant for a
	// caller's bug; from a URL it is only a picture that is not here. Settings saved while
	// the app still shipped backgrounds name /files/backgrounds/..., which must stay a 404.
	let filePath: string | null;
	try { filePath = resolveImageFile(requestedFilePath(pathname, '/files/')); }
	catch { filePath = null; }
	// A name that is not a picture format is not served at all, whatever sits on disk: this
	// route answers with pictures, so there is no honest type to give one and a guess is how
	// a stored file becomes a page on this origin.
	const type = filePath && imageContentType(filePath);
	if (filePath && type) {
		// Stored pictures receive a new path whenever their contents change, so their URL is
		// immutable. Keep them in the browser's private cache: a phone should not fetch the
		// same portrait again on every view, while a shared proxy must never retain user art.
		return new Response(Bun.file(filePath), {
			headers: imageHeaders(type, 'private, max-age=31536000, immutable')
		});
	}
	return new Response('Not found', { status: 404 });
}

/** A clean page for blocked devices that shows the IP the host needs to allow.
 *  Auto-retries every few seconds, so the moment the host clicks Allow the
 *  device falls through into the app, and each retry keeps the attempt fresh
 *  in the settings panel's waiting list. */
function forbidden(ip: string | null): Response {
	const shown = ip ? normalizeIp(ip) : 'unknown';
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="refresh" content="5" />
<title>Access denied · ChungusHub</title>
<style>
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#1a1714;color:#e7e2da;
    font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:1.5rem}
  .card{max-width:26rem;text-align:center;background:#221e1a;border:1px solid #3a342d;
    border-radius:16px;padding:2rem 1.6rem;box-shadow:0 20px 60px rgba(0,0,0,.45)}
  h1{font-size:1.2rem;margin:0 0 .6rem}
  p{margin:.4rem 0;line-height:1.5;color:#b8b0a4;font-size:.92rem}
  code{background:#15120f;border:1px solid #3a342d;border-radius:8px;padding:.35rem .6rem;
    display:inline-block;margin-top:.4rem;color:#f0a868;font-size:1.05rem;letter-spacing:.02em}
</style></head><body><div class="card">
  <h1>This device isn't allowed</h1>
  <p>ChungusHub only accepts devices on its allowlist.</p>
  <p>Ask the host to add this address:</p>
  <code>${shown}</code>
  <p>This page retries on its own, so once allowed, you're in.</p>
</div></body></html>`;
	return new Response(html, { status: 403, headers: htmlHeaders(null) });
}

/**
 * What a device gets when it reached this install by a name the install does not answer to.
 * Same look as forbidden(), and deliberately not auto-retrying: the settings file is read at
 * startup, so nothing changes until somebody edits it and starts ChungusHub again.
 *
 * The name is escaped because it is the one thing on this page that came from the request, and
 * a page refusing an attack must not be the attack's way in.
 */
function unknownHost(host: string | null): Response {
	const shown = (host ?? 'nothing').replace(
		/[&<>"]/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string
	);
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Wrong address · ChungusHub</title>
<style>
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#1a1714;color:#e7e2da;
    font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:1.5rem}
  .card{max-width:26rem;text-align:center;background:#221e1a;border:1px solid #3a342d;
    border-radius:16px;padding:2rem 1.6rem;box-shadow:0 20px 60px rgba(0,0,0,.45)}
  h1{font-size:1.2rem;margin:0 0 .6rem}
  p{margin:.4rem 0;line-height:1.5;color:#b8b0a4;font-size:.92rem}
  code{background:#15120f;border:1px solid #3a342d;border-radius:8px;padding:.35rem .6rem;
    display:inline-block;margin-top:.4rem;color:#f0a868;font-size:1.05rem;letter-spacing:.02em}
</style></head><body><div class="card">
  <h1>ChungusHub doesn't answer to this name</h1>
  <p>You reached it as:</p>
  <code>${shown}</code>
  <p>Its own address always works. If this name is yours, add it to
  <code>allowedHostnames</code> in the settings file and start ChungusHub again.</p>
</div></body></html>`;
	return new Response(html, { status: 403, headers: htmlHeaders(null) });
}

/**
 * What every device gets once a restore has been claimed. Same look as forbidden().
 *
 * It exists because the device that asked for the restore had its socket closed in the same
 * second, so from that moment this page is the only surface left that can say what is
 * happening and what the person has to do about it. It auto-retries only when the state
 * ends by itself; a restore waits for someone to relaunch the app, and a page refreshing
 * hopefully behind that instruction would suggest otherwise.
 */
function maintenancePage(state: NonNullable<typeof maintenance>): Response {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${state.retry ? '<meta http-equiv="refresh" content="3" />' : ''}
<title>${state.headline} · ChungusHub</title>
<style>
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#1a1714;color:#e7e2da;
    font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:1.5rem}
  .card{max-width:26rem;text-align:center;background:#221e1a;border:1px solid #3a342d;
    border-radius:16px;padding:2rem 1.6rem;box-shadow:0 20px 60px rgba(0,0,0,.45)}
  h1{font-size:1.2rem;margin:0 0 .6rem}
  p{margin:.4rem 0;line-height:1.5;color:#b8b0a4;font-size:.92rem}
  button{margin-top:1rem;padding:.5rem 1.1rem;border-radius:10px;border:1px solid #3a342d;
    background:#2a251f;color:#e7e2da;font:inherit;font-size:.88rem;cursor:pointer}
  button:hover{background:#332d26}
</style></head><body><div class="card">
  <h1>${state.headline}</h1>
  <p>${state.detail}</p>
  ${state.retry ? '<p>This page comes back on its own when it is done.</p>' : ''}
  ${state.cancellable ? '<button id="cancel" type="button">Cancel the restore</button>' : ''}
</div>
${
	state.cancellable
		? `<script>
document.getElementById('cancel').addEventListener('click', () => {
  fetch('/api/backups/cancel-restore', { method: 'POST' }).finally(() => location.reload());
});
</script>`
		: ''
}
</body></html>`;
	return new Response(html, { status: 503, headers: htmlHeaders(null) });
}

/** App artwork only, embedded because locked devices cannot fetch static assets yet. */
let unlockMark: string | null | undefined;

function loginPage(host: string | null, status = 200): Response {
	if (unlockMark === undefined) {
		try { unlockMark = readFileSync(join(CLIENT_DIR, 'icons', 'icon-192.png')).toString('base64'); }
		catch { unlockMark = null; } // Still usable before the client is built.
	}
	return new Response(renderUnlockPage(unlockMark), { status, headers: htmlHeaders(host) });
}

// ===== API =====

async function handleApi(req: Request, url: URL, clientIp: string | null): Promise<Response> {
	const path = url.pathname;

	// Client-readable runtime config. `dataEpoch` is how a device finds out its whole world
	// was replaced. It compares the value it booted with on every reconnect, because the
	// announcement cannot be pushed: a restore closes every socket before it starts.
	// `dataAhead` rides along because it is the same kind of fact: something happened to this
	// data folder that the running app cannot undo and the reader has to be told about.
	if (path === '/api/config') return json({ dataEpoch, dataAhead });

	// ----- Shared prompt debug log -----
	// Backfill the panel when a device opens it (the live feed rides the WebSocket).
	if (path === '/api/debug/prompt-log' && req.method === 'GET') {
		return json({ entries: promptLog.snapshot(), limit: promptLog.getLimit() });
	}
	if (path === '/api/debug/prompt-log/limit' && req.method === 'POST') {
		let body: unknown;
		try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
		const limit = body && typeof body === 'object' ? (body as { limit?: unknown }).limit : undefined;
		if (!validPromptLogLimit(limit)) return json({ error: `Limit must be an integer from 1 to ${MAX_PROMPT_LOG_LIMIT}` }, 400);
		promptLog.setLimit(limit);
		broadcastPromptRetention();
		return json({ entries: promptLog.snapshot(), limit: promptLog.getLimit() });
	}
	// Clear from any device wipes it for all of them.
	if (path === '/api/debug/prompt-log/clear' && req.method === 'POST') {
		promptLog.clear();
		for (const ws of debugSockets) ws.send(JSON.stringify({ t: 'prompt-log-clear' }));
		return json({ ok: true });
	}

	// ----- Access control (IP allowlist) -----
	// All three return the same full snapshot so the settings UI can refresh its
	// allowed + waiting lists from any of them in one go. `online` = IPs holding
	// a live WebSocket right now, rendered as presence dots on the device list.
	const accessInfo = () =>
		json({
			allowed: listAllowed(),
			recent: listDenied(),
			online: [...new Set([...sockets].map((ws) => ws.data.ip).filter((ip) => ip !== null))],
			yourIp: clientIp ? normalizeIp(clientIp) : null,
			// Whether this device would get past the allowlist if it were on, answered here
			// rather than worked out from `allowed`: that list holds the file's entries alone,
			// so loopback and the env seeds pass a gate they never appear in. The settings UI
			// asks before switching the gate on, and a wrong answer there locks somebody out.
			yourIpAllowed: isAllowed(clientIp)
		});
	if (path === '/api/access' && req.method === 'GET') {
		return accessInfo();
	}
	if (path === '/api/access/allow' && req.method === 'POST') {
		const { ip } = (await req.json()) as { ip?: string };
		// A malformed address is the caller's mistake, not the server's: 400 with the
		// reason, rather than the catch-all's 500 for something that went wrong here.
		try {
			allowIp(String(ip ?? ''));
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 400);
		}
		return accessInfo();
	}
	if (path === '/api/access/revoke' && req.method === 'POST') {
		const { ip } = (await req.json()) as { ip?: string };
		revokeIp(String(ip ?? ''));
		return accessInfo();
	}
	// The Vite dev gate blocks LAN devices itself (they never reach this process)
	// and reports them here so the waiting list works in dev too. Loopback only:
	// that's the dev proxy and the host itself.
	if (path === '/api/access/record-denied' && req.method === 'POST') {
		if (!isLoopback(clientIp)) return json({ error: 'Loopback only.' }, 403);
		const { ip } = (await req.json()) as { ip?: string };
		recordDenied(String(ip ?? ''));
		return json({ ok: true });
	}

	// ----- Security (network access + allowlist toggle + password lock) -----
	if (path === '/api/security' && req.method === 'GET') {
		return json({
			networkAccessEnabled: security.isNetworkAccessEnabled(),
			ipAllowlistEnabled: security.isIpAllowlistEnabled(),
			passwordEnabled: security.isPasswordEnabled(),
			passwordSet: security.hasPassword(),
			sessionIdleMinutes: security.getSessionIdleMinutes()
		});
	}
	// The master switch, and it moves the listening socket rather than turning arrivals
	// away: off means the port exists on loopback alone, so a device on the network
	// finds nothing there to refuse it. The rebind is deferred one tick so this reply
	// is on the wire first: closing the socket takes its own connection with it.
	if (path === '/api/security/network-access' && req.method === 'POST') {
		const { enabled } = (await req.json()) as { enabled?: boolean };
		security.setNetworkAccessEnabled(enabled === true);
		setTimeout(rebindNetwork, 100);
		return json({ ok: true });
	}
	if (path === '/api/security/ip-allowlist' && req.method === 'POST') {
		const { enabled } = (await req.json()) as { enabled?: boolean };
		const on = enabled !== false;
		security.setIpAllowlistEnabled(on);
		if (on) kickAllSockets();
		return json({ ok: true });
	}
	if (path === '/api/security/password' && req.method === 'POST') {
		const { password } = (await req.json()) as { password?: string };
		const pw = String(password ?? '');
		if (pw.length < 4) return json({ error: 'Password must be at least 4 characters.' }, 400);
		// Every other device is logged out; the fresh cookie keeps this one in.
		const token = security.setPassword(pw);
		kickAllSockets();
		return json({ ok: true }, 200, { 'set-cookie': security.sessionCookie(token) });
	}
	// Flip the lock on/off; the stored password survives an off. Turning it on
	// kicks every socket so open apps re-pass the gate, same as the allowlist.
	if (path === '/api/security/password/enabled' && req.method === 'POST') {
		const { enabled } = (await req.json()) as { enabled?: boolean };
		const on = enabled === true;
		security.setPasswordLockEnabled(on);
		if (on) kickAllSockets();
		return json({ ok: true });
	}
	// How long a device may go idle before it must unlock again, 0 meaning never.
	// No socket kick: the window is read per request, so a shortened one refuses the
	// devices it just expired on their next one.
	if (path === '/api/security/session-idle' && req.method === 'POST') {
		try {
			const { minutes } = (await req.json()) as { minutes?: unknown };
			// Never coerced: Number(null), Number('') and Number([]) are all 0, which is the
			// most permissive answer this gate has, so a malformed body would quietly stop
			// the lock from ever asking again.
			if (typeof minutes !== 'number') throw new Error('The idle timeout must be a number.');
			security.setSessionIdleMinutes(minutes);
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 400);
		}
		return json({ ok: true });
	}

	if (path === '/api/card-assets/fetch' && req.method === 'POST') {
		try {
			const { url } = await req.json() as { url?: unknown };
			if (typeof url !== 'string' || url.length > 8192) return json({ error: 'Invalid card asset address.' }, 400);
			const asset = await downloadCardAsset(url);
			return new Response(asset.bytes, { headers: { 'content-type': 'application/octet-stream',
				'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
		} catch {
			return json({ error: 'Card asset could not be downloaded from a public HTTPS address.' }, 400);
		}
	}

	// ----- Backups -----
	if (path === '/api/backups' && req.method === 'GET') {
		const payload = backupService.payload();
		return json({
			...payload,
			lastError: lastRestoreError ?? payload.lastError,
			schemaVersion: LATEST_SCHEMA_VERSION,
			// A restore applies on the next launch, so the page has to be able to say that
			// this one is already claimed rather than offering the button again.
			restorePending: readJournal()?.snapshotId ?? null
		});
	}
	// 202 rather than a result: a snapshot of a large library outlives any sensible request
	// timeout, and the page that asked may well be closed before it finishes. The job runs
	// server-side and the row reports itself.
	if (path === '/api/backups/snapshot' && req.method === 'POST') {
		const { label } = (await req.json()) as { label?: string };
		if (backupService.isBusy()) {
			return json({ error: 'A backup is already running. Wait for it to finish, then try again.' }, 409);
		}
		// A new job opens a new chapter, so a restore refusal from last week stops being the
		// page's headline now: the job's own outcome is the current one.
		lastRestoreError = null;
		void backupService.snapshot('manual', typeof label === 'string' ? label : null).catch((error) => {
			console.error('[backup] snapshot failed:', error);
		});
		return json({ started: true }, 202);
	}
	if (path === '/api/backups/export' && req.method === 'POST') {
		const { id } = (await req.json()) as { id?: string };
		if (typeof id !== 'string') return json({ error: 'POST /api/backups/export expects { id }.' }, 400);
		if (backupService.isBusy()) {
			return json({ error: 'A backup operation is already running. Wait for it to finish, then try again.' }, 409);
		}
		try {
			return json(await backupService.exportPortable(id));
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, 400);
		}
	}
	if (path === '/api/backups/export/download' && req.method === 'GET') {
		const download = takePreparedExport(url.searchParams.get('token') ?? '');
		if (!download) return json({ error: 'This backup download is missing or has expired.' }, 404);
		const fallback = download.filename.replace(/[^A-Za-z0-9._-]/g, '_');
		return new Response(download.body, {
			headers: {
				'content-type': 'application/zip',
				'content-length': String(download.size),
				'content-disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(download.filename)}`,
				'x-content-type-options': 'nosniff',
				'cache-control': 'no-store'
			}
		});
	}
	if (path === '/api/backups/import' && req.method === 'POST') {
		if (backupService.isBusy()) {
			return json({ error: 'A backup operation is already running. Wait for it to finish, then try again.' }, 409);
		}
		try {
			const manifest = await backupService.importPortable(req.body);
			return json({ manifest });
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, 400);
		}
	}
	if (path === '/api/backups/restore' && req.method === 'POST') {
		const { id } = (await req.json()) as { id?: string };
		const manifest = typeof id === 'string' ? readManifest(id) : null;
		if (!manifest) return json({ error: `No readable snapshot named "${id}".` }, 404);
		const blocked = restoreBlockedReason(manifest, LATEST_SCHEMA_VERSION);
		if (blocked) return json({ error: blocked }, 409);
		if (backupService.isBusy()) {
			return json({ error: 'A backup is already running. Wait for it to finish, then try again.' }, 409);
		}
		// Maintenance goes up inside the handler so every request arriving after this one is
		// already being turned away, while this reply still travels on a socket that has not
		// been closed yet.
		maintenance = {
			headline: 'Preparing to restore',
			detail: 'Saving the current data first, so this can be undone.',
			retry: true
		};
		lastRestoreError = null;
		void runRestore(manifest.id, manifest.createdAt);
		return json({ started: true }, 202);
	}
	// Every chat, character, preset, connection and picture, gone for every device. The
	// confirmation is typed and held in the client; the body here only rules out a stray POST.
	if (path === '/api/data/wipe' && req.method === 'POST') {
		const { confirm, backupFirst, deleteBackups } = (await req.json()) as {
			confirm?: unknown;
			backupFirst?: unknown;
			deleteBackups?: unknown;
		};
		if (confirm !== 'delete-all-data') {
			return json({ error: 'POST /api/data/wipe expects { confirm: "delete-all-data" }.' }, 400);
		}
		if (maintenance || backupService.isBusy()) {
			return json({ error: 'A backup operation is already running. Wait for it to finish, then try again.' }, 409);
		}
		maintenance = {
			headline: 'Deleting all data',
			detail: 'This takes a moment.',
			retry: true
		};
		try {
			quiesceForRestore('Deleting all data');
			// A copy made in order to be deleted a moment later is no copy.
			if (backupFirst === true && deleteBackups !== true) {
				await backupService.snapshot('manual', 'Before deleting all data', { prune: false });
			}
			// Kept with the backups, or the default retention would prune what is being kept.
			await wipeData(deleteBackups === true ? [] : ['backupSettings']);
			if (deleteBackups === true) backupService.remove(backupService.payload().snapshots.map((s) => s.id));
			backupService.forgetChanges();
			// Every other device compares this on reconnect and reloads.
			dataEpoch = Date.now();
			serverDb.setSetting('dataEpoch', String(dataEpoch));
			return json({ ok: true });
		} catch (error) {
			console.error('[wipe] could not delete all data:', error);
			return json({ error: error instanceof Error ? error.message : String(error) }, 500);
		} finally {
			maintenance = null;
		}
	}
	// Withdraw a claimed restore before the relaunch applies it. Nothing has been destroyed
	// at that point (the claim is one small file), so the way back costs nothing, and an
	// armed restore that could only be disarmed by executing it would be a trap.
	if (path === '/api/backups/cancel-restore' && req.method === 'POST') {
		if (backupService.isBusy()) {
			return json({ error: 'The restore is still being prepared. Try again in a moment.' }, 409);
		}
		if (!readJournal()) return json({ error: 'No restore is waiting.' }, 409);
		cancelPendingRestore();
		maintenance = null;
		lastRestoreError = null;
		return json({ ok: true });
	}
	if (path === '/api/backups/delete' && req.method === 'POST') {
		const { ids } = (await req.json()) as { ids?: unknown };
		if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
			return json({ error: 'POST /api/backups/delete expects { ids: [...] }.' }, 400);
		}
		try {
			const removed = backupService.remove(ids as string[]);
			return json({ removed });
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 409);
		}
	}
	if (path === '/api/backups/pin' && req.method === 'POST') {
		const { id, pinned } = (await req.json()) as { id?: string; pinned?: boolean };
		if (typeof id !== 'string') return json({ error: 'POST /api/backups/pin expects { id }.' }, 400);
		try {
			const manifest = patchManifest(id, { pinned: pinned === true });
			broadcastSync('backups', null);
			return json({ manifest });
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 404);
		}
	}
	// What restoring this one would discard, counted on the live database at the moment the
	// reader is about to decide. Messages are in there beside chats because they are the
	// actual work: "1 chat" can be four hours of writing.
	if (path === '/api/backups/loss' && req.method === 'GET') {
		const id = url.searchParams.get('id') ?? '';
		const manifest = readManifest(id);
		if (!manifest) return json({ error: `No readable snapshot named "${id}".` }, 404);
		return json({ since: manifest.createdAt, ...serverDb.createdSince(manifest.createdAt) });
	}

	if (path === '/api/health') return json({ ok: true });

	// ----- About -----
	// Asked once, when the About page opens: the data-dir walk reads every file's size and
	// must never ride a render or a sync hint.
	if (path === '/api/about' && req.method === 'GET') return json(installInfo());

	if (path === '/api/rpc/db' && req.method === 'POST') {
		const { method, args, clientId, conversationProtocol } = (await req.json()) as {
			method: string;
			args: unknown[];
			clientId?: string;
			conversationProtocol?: number;
		};
		if (MUTATION_SCOPES[method] && conversationProtocol !== CONVERSATION_PROTOCOL) {
			return json({ error: 'This client uses an older conversation format. Reload before making changes.' }, 409);
		}
		const retentionChange = method === 'setSetting' && args?.[0] === 'generalSettings';
		const previousRetention = retentionChange ? parseReasoningRetention(serverDb.getSetting('generalSettings')) : null;
		let result: unknown;
		try { result = callDbMethod(method, args ?? []); }
		catch (error) {
			if (error instanceof ConversationRecoveryError) broadcastSync('messages', null);
			throw error;
		}
		const scope = MUTATION_SCOPES[method];
		if (scope) broadcastSync(scope, clientId ?? null);
		if (retentionChange) {
			const current = parseReasoningRetention(serverDb.getSetting('generalSettings'));
			if (current.autoClearReasoning && JSON.stringify(previousRetention) !== JSON.stringify(current)) {
				// Enabling/tightening retention rewrites messages, including on the settings writer.
				broadcastSync('messages', null);
			}
		}
		const movesLeaf = method === 'updateChatActiveLeaf' || (method === 'updateChat' &&
			args?.[0] && typeof args[0] === 'object' && (args[0] as { activeLeafId?: unknown }).activeLeafId !== undefined);
		if (movesLeaf && parseReasoningRetention(serverDb.getSetting('generalSettings')).autoClearReasoning) {
			// Navigation is optimistic on its sender; pruning also invalidates that local transcript.
			broadcastSync('messages', null);
		}
		// A card edit reaches the openings of chats nobody has written in yet (server/db.ts
		// refreshSeededGreetings), which is a message write on top of a library one. This hint
		// deliberately goes to EVERY client, the writer included: the device editing the card
		// is the one most likely to have one of those chats open beside the library.
		if (method === 'updateLibraryEntry' && Array.isArray(result) && result.length > 0) {
			broadcastSync('messages', null);
		}
		if (method === 'forkCharacterVersion' && Array.isArray(result) && result.length > 1) {
			broadcastSync('chats', null); // The first fork pins existing chats to Original.
		}
		// Deleting the active persona hands the role to a survivor (server/db.ts holds the
		// one-persona floor), which is a settings write on top of a library one. Every client
		// hears it, the writer included: its own copy of who "you" are is now wrong.
		if (method === 'deleteLibraryEntry' && typeof result === 'string') {
			broadcastSync('settings', null);
		}
		return json({ result });
	}

	// ----- Images -----
	if (path === '/api/images' && req.method === 'POST') {
		const form = await req.formData();
		const original = form.get('file');
		const thumb = form.get('thumb');
		const ext = String(form.get('ext') ?? '.png');
		const category = String(form.get('category') ?? 'characters') as ImageCategory;
		if (!(original instanceof Blob)) return json({ error: 'file required' }, 400);
		const preferredName = form.get('name');
		const rel = await saveImage(
			original,
			thumb instanceof Blob ? thumb : null,
			ext,
			category,
			typeof preferredName === 'string' ? preferredName : null
		);
		broadcastSync('library', String(form.get('clientId') ?? '') || null);
		return json({ path: rel });
	}
	// Every stored picture, and the thumbnail for one. Both serve the rebuild in Settings ›
	// Advanced, which is a client job because the browser holds the only image encoder in
	// the app. Neither carries a sync hint: no row changes, and a rebuilt thumbnail lands at
	// the path every device already asks for.
	if (path === '/api/images' && req.method === 'GET') {
		return json({ paths: listStoredImages() });
	}
	if (path === '/api/images/thumbnail' && req.method === 'POST') {
		const form = await req.formData();
		const rel = String(form.get('path') ?? '');
		const thumb = form.get('thumb');
		if (!(thumb instanceof Blob)) return json({ error: 'thumb required' }, 400);
		await saveThumbnail(rel, thumb);
		backupService.markChanged();
		return json({ ok: true });
	}
	// These two carry no sync hint: a copy is made for a row that is about to be written and
	// announces itself through that row, and a delete follows one. They still tell the backup
	// schedule directly: every write into the data dir says so, whether or not another device
	// needs to hear about it.
	if (path === '/api/images/copy' && req.method === 'POST') {
		const { path: rel, category } = (await req.json()) as {
			path: string;
			category?: ImageCategory;
		};
		const copied = copyImage(rel, category);
		backupService.markChanged();
		return json({ path: copied });
	}
	if (path === '/api/images/delete' && req.method === 'POST') {
		const { path: rel } = (await req.json()) as { path: string };
		// Background removal is an explicit library action; other calls release old assets.
		if (rel.startsWith('images/backgrounds/')) deleteImage(rel);
		else serverDb.deleteUnusedImage(rel);
		backupService.markChanged();
		return json({ ok: true });
	}
	// Imported Google Fonts are authenticated local assets, never remote browser requests.
	if (path === '/api/fonts' && req.method === 'GET') return json({ fonts: fontLibrary.list() });
	if (path === '/api/fonts' && req.method === 'POST') {
		try {
			const { family, clientId } = await req.json() as { family?: unknown; clientId?: string };
			const font = await fontLibrary.import(family);
			broadcastSync('settings', clientId ?? null);
			return json({ font });
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : 'Could not import this font.' }, 400);
		}
	}
	if (path.startsWith('/api/fonts/')) {
		const parts = path.slice('/api/fonts/'.length).split('/');
		if (req.method === 'GET' && parts.length === 2) return fontLibrary.asset(parts[0], parts[1]);
		if (req.method === 'DELETE' && parts.length === 1) {
			try {
				const { clientId } = await req.json().catch(() => ({})) as { clientId?: string };
				await fontLibrary.remove(parts[0]);
				const raw = serverDb.getSetting('appearance');
				if (raw) {
					const appearance = JSON.parse(raw);
					if (appearance.bodyFont === parts[0]) delete appearance.bodyFont;
					if (appearance.uiFont === parts[0]) delete appearance.uiFont;
					serverDb.setSetting('appearance', JSON.stringify(appearance));
				}
				broadcastSync('settings', clientId ?? null);
				return json({ ok: true });
			} catch { return json({ error: 'Could not remove this font.' }, 400); }
		}
	}

	// ----- Backgrounds (bundled defaults + user uploads) -----
	if (path === '/api/backgrounds' && req.method === 'GET') {
		return json({ backgrounds: listBackgrounds() });
	}

	// ----- Presets -----
	if (path === '/api/presets' && req.method === 'GET') {
		return json({ presets: listPresets(), drafts: listDrafts() });
	}
	if (path.startsWith('/api/presets/') && path.endsWith('/draft') && req.method === 'PUT') {
		const id = decodeURIComponent(path.slice('/api/presets/'.length, -'/draft'.length));
		const data = (await req.json()) as PresetFileData & { clientId?: string };
		saveDraft(id, data);
		broadcastSync('presets', data.clientId ?? null);
		return json({ ok: true });
	}
	if (path.startsWith('/api/presets/') && path.endsWith('/draft') && req.method === 'DELETE') {
		const id = decodeURIComponent(path.slice('/api/presets/'.length, -'/draft'.length));
		const { clientId } = (await req.json().catch(() => ({}))) as { clientId?: string };
		deleteDraft(id);
		broadcastSync('presets', clientId ?? null);
		return json({ ok: true });
	}
	if (path.startsWith('/api/presets/') && req.method === 'PUT') {
		const id = decodeURIComponent(path.slice('/api/presets/'.length));
		const data = (await req.json()) as PresetFileData & { clientId?: string };
		savePreset(id, data);
		broadcastSync('presets', data.clientId ?? null);
		return json({ ok: true });
	}
	if (path.startsWith('/api/presets/') && req.method === 'DELETE') {
		const id = decodeURIComponent(path.slice('/api/presets/'.length));
		const { clientId } = (await req.json().catch(() => ({}))) as { clientId?: string };
		deletePreset(id);
		broadcastSync('presets', clientId ?? null);
		return json({ ok: true });
	}

	// ----- LLM (non-streaming control plane) -----
	if (path === '/api/llm/providers' && req.method === 'GET') {
		return json({ providers: providerMetadata() });
	}
	if (path === '/api/llm/models' && req.method === 'POST') {
		const { connectionId, provider, refresh } = (await req.json()) as { connectionId: string; provider: string; refresh?: boolean };
		if (!isProvider(provider)) return json({ error: 'Unknown provider' }, 400);
		if (!connectionId) return json({ error: 'No connection specified' }, 400);
		try {
			const models = await fetchAvailableModels(connectionId, provider, req.signal, refresh === true);
			return json({ models, baseUrl: resolvedBaseUrl(connectionId, provider) });
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 502);
		}
	}
	if (path === '/api/llm/model-endpoints' && req.method === 'POST') {
		const { connectionId, provider, model } = (await req.json()) as { connectionId: string; provider: string; model: string };
		if (!isProvider(provider)) return json({ error: 'Unknown provider' }, 400);
		if (!connectionId) return json({ error: 'No connection specified' }, 400);
		if (!model) return json({ error: 'No model specified' }, 400);
		try {
			return json({ endpoints: await fetchModelEndpoints(connectionId, provider, model) });
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 502);
		}
	}
	if (path === '/api/llm/validate' && req.method === 'POST') {
		const { connectionId, provider, model } = (await req.json()) as { connectionId: string; provider: string; model?: string };
		if (!isProvider(provider)) return json({ error: 'Unknown provider' }, 400);
		if (!connectionId) return json({ valid: false, error: 'No connection specified' });
		try {
			return json({ valid: await validateCredentials(connectionId, provider, model, req.signal) });
		} catch (e) {
			return json({ valid: false, error: e instanceof Error ? e.message : String(e) });
		}
	}
	if (path === '/api/llm/account' && req.method === 'POST') {
		const { connectionId, provider } = (await req.json()) as { connectionId: string; provider: string };
		if (!isProvider(provider)) return json({ error: 'Unknown provider' }, 400);
		if (!connectionId) return json({ error: 'No connection specified' }, 400);
		try {
			return json({ account: await fetchAccount(connectionId, provider) });
		} catch (e) {
			return json({ error: e instanceof Error ? e.message : String(e) }, 502);
		}
	}

	return json({ error: 'Not found' }, 404);
}

// ===== WebSocket message handling (sync + LLM streaming) =====

/**
 * Replies, opening scenes and continuations are persisted by the server. Their generation
 * can outlive the page and its request id. Sidecar engine calls keep their own result paths.
 *
 * The placement shape itself is in shared/generation.ts, since both ends speak it.
 *
 * This writes a finished generation's reply into the story and tells every device, in that
 * order, so a page reading the `messages` hint finds committed state rather than racing it.
 *
 * Returns the new turn's id and the steering notes it really spent, for the `llm-done` frame,
 * or null when there was nothing to land: a stop that kept no text (the reader asked for
 * nothing to be kept), or a chat that was deleted while the model was writing.
 *
 * The broadcast deliberately carries no origin, unlike an ordinary mutation's: the page that
 * started this may be gone, and the one that is still here needs the hint as much as the
 * others. Its own copy defers safely behind `missedSyncWhileStreaming` while it is streaming
 * (architecture/chat-sessions.md).
 */
/** The reply as it gets stored. A rule that fails must never cost a reply already paid for. */
function rewriteReply(content: string, rules: unknown[] | undefined, variantId: string): string {
	if (!Array.isArray(rules)) return content;
	try {
		return applyResponseRegex(content, normalizeRegexRules(rules), variantId);
	} catch (error) {
		console.warn('[regex] could not rewrite a reply:', error);
		return content;
	}
}

function commitGeneration(
	commit: GenerationCommit,
	result: LlmCompletionResult,
	timings: { generationMs: number; firstTokenMs: number | null; reasoningMs: number | null }
): { messageId: string; spentSteeringIds: string[] } | null {
	// The stop contract, and it is the client's rule moved rather than a new one: a stop
	// mid-stream keeps everything that streamed, and only a stop that beat the first token
	// has nothing worth a row.
	if (result.finishReason === 'cancelled' && !result.content.trim()) return null;

	// Chosen here so the response rules can draw by it before the reply is written.
	const variantId = randomUUID();
	const landed = serverDb.commitGeneratedTurn({
		variantId,
		chatId: commit.chatId,
		placement: commit.placement,
		parentId: commit.parentId,
		expectedLeafId: commit.expectedLeafId,
		claimsRoot: commit.claimsRoot,
		content: rewriteReply(result.content, commit.responseRules, variantId),
		thinking: result.thinking ?? null,
		model: result.model,
		provider: result.provider,
		tokensPrompt: result.usage.promptTokens,
		tokensCompletion: result.usage.completionTokens,
		finishReason: result.finishReason,
		generationMs: timings.generationMs,
		firstTokenMs: timings.firstTokenMs,
		reasoningMs: timings.reasoningMs,
		lorebook: commit.lorebook ?? null,
		spendSteeringIds: commit.spendSteeringIds,
		replaceMessageIds: commit.replaceMessageIds
	});
	if (!landed) return null;

	broadcastSync('messages', null);
	if (landed.spentSteeringIds.length) broadcastSync('steering', null);
	return landed;
}

async function handleLlm(ws: ServerWebSocket<SocketData>, msg: {
	id: string;
	connectionId: string;
	provider: string;
	model: string;
	messages: { role: 'user' | 'assistant' | 'system'; content: string; images?: string[] }[];
	maxTokens?: number;
	temperature?: number;
	params?: Record<string, string | number>;
	customBody?: import('../shared/custom-body').CustomBody;
	/** Reasoning/verbosity/media tuning; providers translate what they support. */
	tuning?: import('./llm/types').GenerationTuning;
	/** The connection's OpenRouter routing (openrouter only; ignored elsewhere). */
	routing?: RoutingConfig | null;
	stream?: boolean;
	/** Whether the streamed tokens are wanted back as frames. False for a call whose asker
	 *  reads none (every engine sidecar): the wire still streams, so the idle guard still
	 *  measures silence, but nothing is pushed to a page that would drop it. */
	deliverTokens?: boolean;
	/** Debug-panel label for what kind of query this is ('chat', 'memory', …). */
	source?: string;
	conversationProtocol?: number;
	/** Where this generation's reply belongs in the story, when it belongs in one at all.
	 *  Present for the two paths that CREATE a turn (a reply, an opening scene) and absent
	 *  for every other call, which is what decides who writes the answer down. See
	 *  `commitGeneration`. */
	commit?: GenerationCommit;
	continuation?: ContinuationCommit;
}): Promise<void> {
	if (!isProvider(msg.provider)) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: `Unknown provider: ${msg.provider}` }));
		return;
	}
	if (!msg.connectionId) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'No connection specified' }));
		return;
	}

	if (typeof msg.id !== 'string' || !msg.id) return;
	if (msg.conversationProtocol !== CONVERSATION_PROTOCOL) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'Reload to use the current conversation protocol.' }));
		return;
	}
	let continuationBase: ContinuationBase | null = null;
	if (msg.source === 'continue' || msg.continuation !== undefined) {
		if (!isContinuationCommit(msg.continuation) || msg.commit) {
			ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'Reload to use the continuation context protocol.' }));
			return;
		}
		try { continuationBase = serverDb.captureMessageContinuation(msg.continuation); }
		catch (error) {
			ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: error instanceof Error ? error.message : String(error) }));
			return;
		}
	}
	// A placement that does not typecheck would land a turn somewhere nobody asked for, so it
	// is refused before a token is paid for rather than absorbed at commit time.
	if (msg.commit !== undefined && !isGenerationCommit(msg.commit)) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'Malformed commit placement on the request.' }));
		return;
	}
	if (msg.commit && !msg.commit.placement && (serverDb.getChat(msg.commit.chatId) as { conversationVersion?: number } | null)?.conversationVersion === 2) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'Reload to use the turn/variant generation protocol.' }));
		return;
	}
	if (msg.commit?.placement) {
		try { serverDb.validateConversationGeneration(msg.commit.chatId, msg.commit.placement); }
		catch (error) {
			ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: error instanceof Error ? error.message : String(error) }));
			return;
		}
	}
	// A reused id would orphan the first controller (uncancellable, unclaimable) and let the
	// first generation's ending overwrite the second's. The check is global because the map
	// is: two sockets sharing an id collide in exactly the same way as one socket reusing it.
	if (generations.has(msg.id)) {
		ws.send(JSON.stringify({ t: 'llm-error', id: msg.id, message: 'Duplicate request id: this request is already running.' }));
		return;
	}
	// One turn at a time per chat, and only for the calls that write one. A generation
	// outlives the page that asked for it, so a reader whose tab was discarded can reopen the
	// story, find it looking idle because the reply has not landed yet, and send again. Both
	// would commit, and the chat would hold two replies to one message. The composer's own
	// lock cannot see this: it belongs to a page that no longer exists. Engine calls stay
	// unlocked, since memory folding a chat while a reply is written into it is ordinary.
	const committingChatId = msg.commit?.chatId ?? msg.continuation?.chatId ?? null;
	if (committingChatId) {
		for (const live of generations.values()) {
			if (live.commitChatId === committingChatId && !live.settled) {
				ws.send(
					JSON.stringify({
						t: 'llm-error',
						id: msg.id,
						message: 'A reply is already being written for this chat. Wait for it to land, or stop it first.'
					})
				);
				return;
			}
		}
	}
	const controller = new AbortController();
	const gen: LiveGeneration = {
		controller,
		ws,
		content: '',
		thinking: '',
		settled: null,
		dropTimer: null,
		source: msg.source ?? 'completion',
		commitChatId: committingChatId,
		startedAt: Date.now(),
		retried: false,
		retry: null
	};
	generations.set(msg.id, gen);

	const stream = msg.stream !== false;
	// Default true: a sender that says nothing wants what it asked to stream.
	const deliver = msg.deliverTokens !== false;

	// Capture the request for the shared debug log once, up front, so the request and
	// its result stay paired even if debug is toggled off mid-flight.
	// Every attempt of a retried request is its own entry, so `logId` follows the latest one
	// and `logOpen` says whether that one is still waiting for its result.
	const capture = anyDebug();
	let logId = msg.id;
	let logOpen = false;
	let attempt = 1;
	const logRequest = () => {
		if (!capture) return;
		logId = attempt === 1 ? msg.id : `${msg.id}#${attempt}`;
		logOpen = true;
		const entry: promptLog.PromptLogEntry = {
			id: logId,
			source: msg.source ?? 'completion',
			kind: 'completion',
			provider: msg.provider,
			model: msg.model,
			messages: msg.messages,
			params: msg.params,
			customBody: msg.customBody,
			maxTokens: msg.maxTokens,
			temperature: msg.temperature,
			stream,
			tuning: msg.tuning,
			routing: msg.routing,
			startedAt: Date.now(),
			status: 'pending'
		};
		promptLog.recordRequest(entry);
		broadcastPromptLog({ type: 'request', entry });
		broadcastPromptRetention();
	};
	const logResult = (res: promptLog.PromptLogResult) => {
		if (!logOpen) return;
		logOpen = false;
		if (promptLog.patchResult(logId, res)) broadcastPromptLog({ type: 'result', id: logId, result: res });
	};
	logRequest();

	const announce = (ok: boolean) => {
		if (!committingChatId || controller.signal.aborted) return;
		// A notification is a courtesy: it must never turn a saved reply into a failed one.
		try { announceReply({ chatId: committingChatId, name: serverDb.chatDisplayName(committingChatId), ok }); }
		catch (error) { console.warn('[host] could not announce a reply:', error); }
	};

	// A committing generation stamps its own clocks, because it also writes the row they land
	// on and it is the one side that is present for every frame. The client keeps measuring
	// its own for everything it still persists itself; the two never write the same column.
	// Monotonic rather than the wall clock: these three are durations, and an NTP step or a
	// hand-set clock mid-generation would be written into the row as a negative one.
	let startedAt = performance.now();
	let firstTokenAt: number | null = null;
	let thinkingFirstAt: number | null = null;
	let thinkingLastAt: number | null = null;
	let result: LlmCompletionResult | undefined;
	let serviceTier: PromptLogServiceTier | undefined;

	try {
		result = await complete(msg.connectionId, msg.provider, {
			model: msg.model,
			messages: msg.messages,
			maxTokens: msg.maxTokens,
			temperature: msg.temperature,
			params: msg.params,
			customBody: msg.customBody,
			tuning: msg.tuning,
			routing: msg.routing,
			signal: controller.signal,
			onRetry: (notice, reason) => {
				if (notice) logResult({ status: 'error', endedAt: Date.now(), error: reason, serviceTier: serviceTier && { ...serviceTier } });
				gen.retry = notice && { service: notice.service, status: notice.status, attempt: notice.attempt, max: notice.max, until: Date.now() + notice.delayMs };
				emitGeneration(gen, { t: 'llm-retry', id: msg.id, retry: notice });
			},
			// A retry counts as a new attempt: the timings start over and it gets its own entry.
			onRetryAttempt: () => {
				attempt++;
				startedAt = performance.now();
				gen.startedAt = Date.now();
				gen.retried = true;
				logRequest();
				emitGeneration(gen, { t: 'llm-retry-attempt', id: msg.id, runningMs: 0 });
			},
			onServiceTier: capture ? (source, tier) => { (serviceTier ??= {})[source] = tier; } : undefined,
			// Only wire token callbacks when streaming: their presence is what makes the
			// provider issue a streaming request, so stream:false genuinely asks the API for
			// a single non-streamed completion instead of just muting tokens. Every token is
			// KEPT whatever `deliver` says, so a page that was not listening for one can
			// still be handed it; only the frame is withheld, for a caller that reads none.
			onToken: stream
				? (token) => {
						firstTokenAt ??= performance.now();
						gen.content += token;
						if (deliver) emitGeneration(gen, { t: 'llm-token', id: msg.id, token });
					}
				: undefined,
			onThinkingToken: stream
				? (token) => {
						// Reasoning counts as the model speaking: on a model that thinks first, its
						// first thinking token IS the moment the wait ended.
						const at = performance.now();
						firstTokenAt ??= at;
						thinkingFirstAt ??= at;
						thinkingLastAt = at;
						gen.thinking += token;
						if (deliver) emitGeneration(gen, { t: 'llm-thinking', id: msg.id, token });
					}
				: undefined
		});
		const completionError = result.finishReason === 'error'
			? result.error ?? 'The provider reported a generation error without further details.'
			: undefined;
		// The debug log records the GENERATION, and it is filed before the commit on purpose:
		// the model answered and was paid whether or not the reply found a home, so a commit
		// that throws (a parent deleted mid-write) must not turn this into an error row with
		// no usage, no finish reason and none of the text it is the only place to read.
		if (logOpen) {
			const res: promptLog.PromptLogResult = {
				status: completionError ? 'error' : result.finishReason === 'cancelled' ? 'cancelled' : 'done',
				endedAt: Date.now(),
				usage: result.usage,
				serviceTier,
				finishReason: result.finishReason,
				error: completionError,
				model: result.model,
				provider: result.provider,
				responseContent: result.content || undefined,
				responseThinking: result.thinking ?? undefined
			};
			logResult(res);
		}
		if (completionError) {
			emitGeneration(gen, { t: 'llm-error', id: msg.id, message: completionError });
			settleGeneration(msg.id, gen, { error: completionError });
			announce(false);
			return;
		}
		// Before the frame that announces it, so a page told the turn is done can read it.
		const landed = msg.commit
			? commitGeneration(msg.commit, result, {
					generationMs: Math.round(performance.now() - startedAt),
					firstTokenMs: firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
					reasoningMs:
						thinkingFirstAt === null || thinkingLastAt === null
							? null
							: Math.round(thinkingLastAt - thinkingFirstAt)
				})
			: msg.continuation && continuationBase
				? serverDb.commitMessageContinuation(msg.continuation, continuationBase, {
					content: rewriteReply(result.content, msg.continuation.responseRules, msg.continuation.variantId), thinking: result.thinking ?? null,
					tokensPrompt: result.usage.promptTokens, tokensCompletion: result.usage.completionTokens,
					finishReason: result.finishReason, generationMs: Math.round(performance.now() - startedAt),
					reasoningMs: thinkingFirstAt === null || thinkingLastAt === null ? null : Math.round(thinkingLastAt - thinkingFirstAt)
				}) : null;
		if (msg.continuation && landed) {
			broadcastSync('messages', null);
			if (landed.spentSteeringIds.length) broadcastSync('steering', null);
		}
		const committedMessageId = landed?.messageId ?? null;
		const spentSteeringIds = landed?.spentSteeringIds ?? [];
		emitGeneration(gen, { t: 'llm-done', id: msg.id, result, committedMessageId, spentSteeringIds });
		settleGeneration(msg.id, gen, { result, committedMessageId, spentSteeringIds });
		if (committedMessageId && result.finishReason !== 'cancelled') announce(true);
	} catch (e) {
		if (e instanceof ConversationRecoveryError) broadcastSync('messages', null);
		const message = e instanceof Error ? e.message : String(e);
		emitGeneration(gen, { t: 'llm-error', id: msg.id, message });
		settleGeneration(msg.id, gen, { error: message });
		announce(false);
		if (logOpen) {
			const res: promptLog.PromptLogResult = {
				status: controller.signal.aborted ? 'cancelled' : 'error',
				endedAt: Date.now(),
				error: message,
				serviceTier,
				responseContent: result ? undefined : gen.content || undefined,
				responseThinking: result ? undefined : gen.thinking || undefined
			};
			logResult(res);
		}
	}
}

/**
 * A page claiming a generation it started before its socket went away: it says how many
 * characters of each stream it already applied, and gets back the remainder plus, when the
 * call has already ended, the ending it missed. Applying those in the order they are sent
 * leaves it exactly where a page that never dropped would be.
 *
 * A generation nobody here has heard of (a server restart, a claim past the window, or a
 * request that died in the socket it was written to) is answered as gone. It must never be
 * left hanging: the asking page has a composer locked on it.
 */
function handleLlmAttach(
	ws: ServerWebSocket<SocketData>,
	msg: { id?: unknown; haveContent?: unknown; haveThinking?: unknown }
): void {
	const id = typeof msg.id === 'string' ? msg.id : '';
	const gen = id ? generations.get(id) : undefined;
	if (!gen) {
		ws.send(JSON.stringify({ t: 'llm-attach-miss', id }));
		return;
	}
	gen.ws = ws;
	const haveContent = typeof msg.haveContent === 'number' ? msg.haveContent : 0;
	const haveThinking = typeof msg.haveThinking === 'number' ? msg.haveThinking : 0;
	ws.send(
		JSON.stringify({
			t: 'llm-attached',
			id,
			content: gen.content.slice(haveContent),
			thinking: gen.thinking.slice(haveThinking),
			runningMs: gen.retried && !gen.settled ? Date.now() - gen.startedAt : null,
			retry: gen.retry && !gen.settled
				? { service: gen.retry.service, status: gen.retry.status, attempt: gen.retry.attempt, max: gen.retry.max, delayMs: Math.max(0, gen.retry.until - Date.now()) }
				: null
		})
	);
	if (gen.settled) {
		if ('result' in gen.settled) {
			ws.send(
				JSON.stringify({
					t: 'llm-done',
					id,
					result: gen.settled.result,
					committedMessageId: gen.settled.committedMessageId,
					spentSteeringIds: gen.settled.spentSteeringIds
				})
			);
		} else {
			ws.send(JSON.stringify({ t: 'llm-error', id, message: gen.settled.error }));
		}
	}
}

/**
 * Answers "is a reply being written for these chats?" for a page that just opened one, or
 * reconnected, or reloaded.
 *
 * A generation outlives the socket that asked for it, but the page's own record of it does
 * not survive a reload: a phone whose tab the OS discarded comes back to a chat that IS busy
 * while nothing on screen says so. It reads as idle, a send is refused by the single-flight
 * rule in handleLlm, and the Stop that would clear it belonged to a page that no longer
 * exists. This is how the chat learns to say what it is doing, and how the Stop becomes
 * reachable again (`llm-cancel` already matches by request id from any socket).
 *
 * Only the calls that WRITE a turn are reported, since only those hold that rule; an engine
 * call blocks nothing and has its own surfaces. The answer carries no tokens and does NOT
 * claim the stream: `gen.ws` stays with whoever is still watching, so a second device asking
 * this question cannot cut the first one off mid-reply.
 */
function handleLlmStatus(ws: ServerWebSocket<SocketData>, msg: { id?: unknown; chatIds?: unknown }): void {
	// An answer carries the asking id back or it correlates with nothing, so a frame without
	// one is dropped rather than answered into the void (the same guard handleLlm keeps).
	if (typeof msg.id !== 'string' || !msg.id) return;
	const wanted = new Set(
		Array.isArray(msg.chatIds) ? msg.chatIds.filter((c): c is string => typeof c === 'string') : []
	);
	const running: { chatId: string; requestId: string; runningMs: number }[] = [];
	for (const [requestId, gen] of generations) {
		if (gen.settled || !gen.commitChatId || !wanted.has(gen.commitChatId)) continue;
		running.push({ chatId: gen.commitChatId, requestId, runningMs: Date.now() - gen.startedAt });
	}
	ws.send(JSON.stringify({ t: 'llm-status-result', id: msg.id, running }));
}

/** The claiming page has the answer and no longer needs the server to hold it. */
function handleLlmRelease(msg: { id?: unknown }): void {
	if (typeof msg.id === 'string' && msg.id) dropGeneration(msg.id);
}


// A backup job re-invokes THIS executable with the job in its environment (backup/job.ts
// explains why it is a process rather than a worker). It must not become a second server,
// and above all must not reach `serverDb.open()` below: opening runs the migrations, which
// is the one thing a pre-upgrade snapshot exists to happen before. Top-level await, so
// nothing past this line runs in a child.
if (process.env[JOB_ENV]) {
	await runJobChild();
}

// A setting this process cannot read is a setting it would silently substitute a default for,
// and the two it decides are where the data lives and who can reach it.
if (CONFIG_ISSUES.length > 0) {
	fatal(['ChungusHub could not read its settings, so it has not started.', '', ...CONFIG_ISSUES]);
}
ensureDirs();
ensureConfigFile();
// Refuse a backup folder nested inside the data folder, or the reverse, at boot rather than
// on the second snapshot, which is when it would otherwise become visible: by then the
// snapshots contain each other.
try {
	assertBackupDirUsable();
} catch (error) {
	fatal([
		'ChungusHub cannot use these two folders together, so it has not started.',
		'',
		error instanceof Error ? error.message : String(error)
	]);
}

const startedAt = Date.now();
/** The port actually being served, which is only knowable once the socket is open (a
 *  configured 0 asks the OS to choose). Answered to whoever else tries this data folder. */
let boundPort = PORT;
// Before the restore swap and before any database is opened, which is what this has to stand in
// front of: the folder exists by now (`ensureDirs` above, and the claim needs it to), but from
// here on every line writes into it.
let alreadyRunning: RunningInstance | null = null;
try {
	alreadyRunning = await claimDataDir(DATA_DIR, () => ({
		pid: process.pid,
		port: boundPort,
		startedAt
	}));
} catch (error) {
	// A claim that cannot be settled either way is not a folder going spare: carrying on would
	// be the guess this whole mechanism exists to refuse.
	fatal([
		'ChungusHub could not tell whether another copy is using this data folder, so it has not started.',
		`  ${DATA_DIR}`,
		'',
		error instanceof Error ? error.message : String(error)
	]);
}
if (alreadyRunning) {
	fatal([
		'ChungusHub is already using this data folder, so this copy has not started.',
		`  ${DATA_DIR}`,
		'',
		alreadyRunning.pid
			? `The copy holding it is serving on port ${alreadyRunning.port} (process ${alreadyRunning.pid}).`
			: 'Another copy is holding it.',
		'',
		'Close that one first, or point this copy at a different folder:',
		`  "dataDir" in ${CONFIG_PATH}`
	]);
}

security.initializeSecurity();

// A marker means a restore was claimed, or was cut short part-way through. Either way the
// swap runs HERE and only here: nothing has opened a database yet, which is the one moment
// this process is able to replace its own database file at all (backup/restore.ts).
let restoredFrom: string | null;
try {
	restoredFrom = await resumeInterruptedRestore();
} catch (error) {
	// Nothing live is removed before the snapshot has been checked, so a refusal here leaves the
	// data as it was. Said plainly, with the way out: the journal is what makes every launch
	// try the same restore again.
	fatal([
		'ChungusHub could not apply the restore it was asked to, so it has not started.',
		error instanceof Error ? error.message : String(error),
		'',
		'Nothing was removed before the snapshot was checked. To start without restoring,',
		'delete the restore marker and launch again:',
		`  ${journalPath()}`
	]);
}
// Read once, after the restore has decided which database this is, and used twice below.
const schemaOnDisk = schemaVersionOnDisk();
/**
 * Data written by a build newer than this one. Migrations only run forward, so this build sees
 * a schema it was never written against: it reads what it knows and writes rows the newer build
 * may not accept back. Said out loud and then allowed, because the alternative is an install
 * that refuses to open the only copy of someone's work, and the pre-upgrade snapshot the newer
 * build took still holds the data as it was.
 */
dataAhead = schemaOnDisk > LATEST_SCHEMA_VERSION;
if (dataAhead) {
	console.log('');
	console.log(`  This data folder was last used by a NEWER ChungusHub (data format ${schemaOnDisk}; this one reads ${LATEST_SCHEMA_VERSION}).`);
	console.log('  Writing here with this build can damage it. Update this copy, or open the folder');
	console.log('  with the newer build again. To go back instead, restore the snapshot taken before');
	console.log('  that upgrade from Settings → Backups.');
}
await snapshotBeforeUpgrade(schemaOnDisk);
// Open the database now: a broken file or failing migration kills the boot loudly
// instead of surfacing on the first request (the handle itself binds lazily, see db.ts).
serverDb.open();
// Planner statistics drift as chats grow; refresh them on a slow clock that never keeps
// the process alive by itself.
setInterval(() => serverDb.optimize(), OPTIMIZE_INTERVAL_MS).unref();
// Stamp the epoch only now: writing it any earlier would mean opening the database, and
// opening runs the migrations the pre-upgrade snapshot above has to land in front of.
if (restoredFrom) {
	serverDb.setSetting('dataEpoch', String(Date.now()));
	// The search index addresses messages by rowid, which a snapshot need not have kept.
	serverDb.rebuildSearchIndex();
}
dataEpoch = Number(serverDb.getSetting('dataEpoch') ?? '0') || 0;
runBootSweeps();
ensureBackupStoreMarkers();
const abandonedSnapshots = sweepAbandonedSnapshots();
if (abandonedSnapshots > 0) {
	console.log(`[backup] cleared ${abandonedSnapshots} half-written snapshot(s) from an interrupted job.`);
}
const abandonedPortableFiles = sweepPortableTemps();
if (abandonedPortableFiles > 0) {
	console.log(`[backup] cleared ${abandonedPortableFiles} unfinished portable archive file(s).`);
}
backupService.configure((scope) => broadcastSync(scope, null));
backupService.pruneNow();
backupService.startSchedule();

/**
 * The most valuable snapshot the app takes, and the only one whose timing carries weight: it
 * has to land before the migrations run, which means before `serverDb.open()`. A schema
 * version of 0 is a fresh install with nothing to protect.
 *
 * A failure here stops the boot instead of upgrading unprotected, because "the backup did
 * not happen" is precisely the sentence nobody reads in a log. The way past it is named on
 * screen rather than left to be guessed, so a full disk is an inconvenience and not a wall.
 */
async function snapshotBeforeUpgrade(onDisk: number): Promise<void> {
	if (onDisk === 0 || onDisk >= LATEST_SCHEMA_VERSION && !hasLegacyConversationsOnDisk()) return;
	if (process.env.CHUNGUS_SKIP_UPGRADE_BACKUP === '1') {
		console.log('  CHUNGUS_SKIP_UPGRADE_BACKUP is set: upgrading the database without a backup.');
		return;
	}
	console.log('');
	console.log(`  Upgrading the database (format ${onDisk} to ${LATEST_SCHEMA_VERSION}).`);
	console.log('  Backing up first. On a large library this takes a moment.');
	try {
		const manifest = await backupService.snapshot(
			'preUpgrade',
			`Before upgrading to database format ${LATEST_SCHEMA_VERSION}`,
			// Nothing may read a setting yet: `getSetting` would open the database, and
			// opening is what runs the migrations this snapshot is standing in front of.
			{ prune: false }
		);
		console.log(`  Backed up as ${manifest.id}.`);
	} catch (error) {
		fatal([
			'ChungusHub could not back up before upgrading the database, so it has not upgraded it.',
			error instanceof Error ? error.message : String(error),
			'Free some disk space and start it again, or set CHUNGUS_SKIP_UPGRADE_BACKUP=1',
			'to upgrade without one.'
		]);
	}
}

/** Where the listening socket is opened. This is the whole of the network-access
 *  switch: off and the port exists on loopback only, so a device on the network has
 *  nothing to connect to rather than something that turns it away. */
function bindHostname(): string {
	return security.isNetworkAccessEnabled() ? HOST : '127.0.0.1';
}

// Second generic is Bun's declarative `routes` path union; we dispatch every path in
// `fetch` below, so it stays at its `never` default.
function serve(hostname: string) {
	return Bun.serve<SocketData>({
		port: PORT,
		hostname,
		// Portable backups can be much larger than an image. Bun enforces this ceiling
		// before the streaming importer sees the request; keep it high enough that the
		// importer's live disk-space guard is the practical limit instead.
		maxRequestBodySize: 1024 ** 4,

		async fetch(req, srv) {
			const url = new URL(req.url);
			const path = url.pathname;

			// Ahead of everything, static files and the login included.
			if (!fromHostApp(req.headers.get('cookie'))) return new Response('Forbidden', { status: 403 });

			// Only local proxies may supply a visitor address. Use their appended peer,
			// never the visitor-controlled prefix, and keep unknown public visitors gated.
			const socketIp = srv.requestIP(req)?.address ?? null;
			const clientIp = requestClientIp(socketIp, req.headers, ALLOWED_HOSTNAMES);

			// Access gate: only allowlisted IPs (and the loopback host) get past here,
			// unless the allowlist has been switched off in Settings → Security. A denied
			// attempt is remembered so the settings UI can offer one-click allow.
			if (security.isIpAllowlistEnabled() && !isAllowed(clientIp)) {
				recordDenied(clientIp);
				return forbidden(clientIp);
			}

			const host = req.headers.get('host');

			// Host gate: this server only answers to names it is actually reachable as. It
			// covers every request, reads included, because the attack it refuses arrives
			// same-origin: a name somebody registered and pointed at this machine satisfies
			// the check below honestly, and a page on it may read every answer it gets.
			if (!isKnownHost(host, KNOWN_HOSTS)) {
				if (path.startsWith('/api/') || path.startsWith('/files/') || path === '/ws') {
					return json({ error: 'ChungusHub does not answer to this name.' }, 403);
				}
				return unknownHost(host);
			}

			// Cross-site gate: an API call that changes something has to come from one of
			// this app's own pages. It sits above the password gate because it refuses a
			// request no session should rescue, the login included: a page that can post
			// this one can post that one. Reads stay open, since nothing here mutates on a
			// GET and a caller from another site cannot read the answer anyway.
			if (
				path.startsWith('/api/') &&
				req.method !== 'GET' &&
				req.method !== 'HEAD' &&
				!fromOurOwnOrigin(req.headers)
			) {
				return json({ error: 'This request came from another site.' }, 403);
			}

			// Login must stay reachable for devices that haven't unlocked yet.
			if (path === '/api/auth/login' && req.method === 'POST') {
				try {
					const { password } = (await req.json()) as { password?: string };
					const ip = clientIp ? normalizeIp(clientIp) : 'unknown';
					if (security.isLockedOut(ip)) return json({ error: 'Too many attempts.' }, 429);
					const token = security.login(String(password ?? ''), ip);
					if (!token) return json({ error: 'Wrong password.' }, security.isLockedOut(ip) ? 429 : 401);
					return json({ ok: true }, 200, { 'set-cookie': security.sessionCookie(token) });
				} catch (e) {
					return json({ error: e instanceof Error ? e.message : String(e) }, 400);
				}
			}

			// The unlock page has a stable URL so the dev proxy can redirect to it too.
			// Already-unlocked (or exempt) devices just bounce home.
			const needsUnlock =
				security.isPasswordEnabled() &&
				!isLoopback(clientIp) &&
				!security.hasValidSession(req.headers.get('cookie'));
			if (path === '/unlock') {
				if (needsUnlock) return loginPage(host);
				return new Response(null, { status: 302, headers: { location: '/' } });
			}

			// Password gate: with a password set, every non-loopback device needs a
			// session cookie. Page loads bounce to the unlock screen; API/files/WS get 401.
			if (needsUnlock) {
				if (path.startsWith('/api/') || path.startsWith('/files/') || path === '/ws') {
					return json({ error: 'Password required.' }, 401);
				}
				return new Response(null, { status: 302, headers: { location: '/unlock' } });
			}

			// Restore in progress: the database is closed and the files under it are being
			// replaced, so there is nothing this process can answer truthfully. Sits below the
			// security gates on purpose: a device that is not allowed in learns that, not what
			// this install happens to be doing.
			if (maintenance) {
				// Two reads stay open (the Backups page is the surface that has to keep
				// saying what is happening, and it cannot do that through a gate that refuses
				// it), plus the one mutation that ENDS this state: cancelling the claimed
				// restore. All three sit behind the same gates as everything else.
				const readable =
					req.method === 'GET' && (path === '/api/backups' || path === '/api/config');
				const cancel = req.method === 'POST' && path === '/api/backups/cancel-restore';
				if (!readable && !cancel) {
					if (path.startsWith('/api/') || path.startsWith('/files/') || path === '/ws') {
						// Both lines, not just the headline: a launching app draws its own card
						// from this and would otherwise name the state without saying what to do.
						return json(
							{ error: maintenance.headline, detail: maintenance.detail, maintenance: true },
							503
						);
					}
					return maintenancePage(maintenance);
				}
			}

			// WebSocket upgrade. Same-origin policy does not cover a socket, so without the
			// check any page in the reader's browser can open one, and everything a socket
			// carries (including generations addressed by their request keys) is on the other
			// side of it.
			if (path === '/ws') {
				if (!fromOurOwnHost(req.headers)) {
					return new Response('This upgrade came from another site.', { status: 403 });
				}
				const clientId = url.searchParams.get('clientId') ?? crypto.randomUUID();
				const ip = clientIp ? normalizeIp(clientIp) : null;
				if (srv.upgrade(req, { data: { clientId, ip } })) return undefined as unknown as Response;
				return new Response('Upgrade failed', { status: 400 });
			}

			// Image files (served directly; access is already gated by IP above).
			if (path.startsWith('/files/')) {
				return serveImage(path);
			}

			if (path.startsWith('/api/')) {
				try {
					return await handleApi(req, url, clientIp);
				} catch (e) {
					return json({ error: e instanceof Error ? e.message : String(e) }, 500);
				}
			}

			// Static PWA.
			return serveStaticAsset(CLIENT_DIR, path, req, htmlHeaders(host));
		},

		websocket: {
			open(ws) {
				sockets.add(ws);
			},
			close(ws) {
				sockets.delete(ws);
				debugSockets.delete(ws);
				// Detach, never abort. A backgrounded phone has this socket torn down by the
				// OS mid-reply, and aborting here threw away the call and every token the
				// reader had already watched arrive. The generation keeps running with nobody
				// listening; whoever comes back claims it (`llm-attach`).
				for (const gen of generations.values()) {
					if (gen.ws === ws) gen.ws = null;
				}
			},
			async message(ws, raw) {
				let msg: { t: string; [k: string]: unknown };
				try {
					msg = JSON.parse(String(raw));
				} catch {
					return;
				}
				// `null`, numbers, and other non-object frames parse fine and then explode on
				// property access. Drop anything that isn't a routable message.
				if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
				if (msg.t === 'llm') {
					await handleLlm(ws, msg as never);
				} else if (msg.t === 'debug') {
					// This device toggled its debug panel; track it so the server captures +
					// broadcasts prompt logs only while someone is listening.
					if (msg.on) debugSockets.add(ws);
					else debugSockets.delete(ws);
				} else if (msg.t === 'llm-status') {
					handleLlmStatus(ws, msg as never);
				} else if (msg.t === 'llm-attach') {
					handleLlmAttach(ws, msg as never);
				} else if (msg.t === 'llm-release') {
					handleLlmRelease(msg as never);
				} else if (msg.t === 'llm-cancel') {
					// Matched by request id across every socket, so a Stop lands even after
					// the requesting socket reconnects.
					generations.get(String(msg.id))?.controller.abort();
				} else if (msg.t === 'ping') {
					ws.send(JSON.stringify({ t: 'pong' }));
				}
			}
		}
	});
}

/** The socket. A taken port is the likeliest way a first launch ends, so it is answered
 *  in words rather than as an EADDRINUSE trace, and no bind failure is left to raise. */
async function bootServer(hostname: string) {
	try {
		return await serveWhenFree(hostname);
	} catch (error) {
		if ((error as { code?: string }).code !== 'EADDRINUSE') {
			fatal([
				`ChungusHub could not open port ${PORT} on ${hostname}.`,
				error instanceof Error ? error.message : String(error)
			]);
		}
		fatal([
			`Port ${PORT} is already in use, so ChungusHub has nothing to listen on.`,
			'',
			'Close whatever is holding it, or give ChungusHub a port of its own:',
			'',
			`  "port" in ${CONFIG_PATH}`
		]);
	}
}

/**
 * A port is not free the instant its holder stops: the process still has to be torn down, and
 * a predecessor that died a moment ago is exactly what the next launch is racing. Left to fail
 * on the first attempt, a crash costs a restart by hand; waited out, it costs a blink. The wait
 * is bounded and says so on screen, so a port genuinely taken by something else still ends here
 * with the same sentence, a few seconds later.
 */
const BIND_WAIT_MS = 5_000;
const BIND_RETRY_MS = 100;

async function serveWhenFree(hostname: string) {
	const deadline = Date.now() + BIND_WAIT_MS;
	let said = false;
	for (;;) {
		try {
			return serve(hostname);
		} catch (error) {
			if ((error as { code?: string }).code !== 'EADDRINUSE' || Date.now() >= deadline) throw error;
			if (!said) {
				console.log(`  Port ${PORT} is busy. Waiting for it to come free…`);
				said = true;
			}
			await Bun.sleep(BIND_RETRY_MS);
		}
	}
}

let server = await bootServer(bindHostname());
boundPort = server.port ?? PORT;

/**
 * Rebinds run one at a time, in a queue. Two flips arriving together would otherwise
 * both read the current address, both find it stale, both close the socket, and then
 * race each other onto the port: the loser gets EADDRINUSE and the process dies with
 * nothing listening. A double tap on the switch is enough to do it.
 *
 * Each link re-reads the switch rather than carrying the value it was queued with, so
 * a burst collapses to the binding the last flip asked for and the ones behind it find
 * the address already correct and return.
 */
let rebindQueue: Promise<void> = Promise.resolve();

function rebindNetwork(): void {
	rebindQueue = rebindQueue.then(applyBinding);
}

/** Re-open the socket on the host the switch now calls for. Every live connection goes
 *  with the old one, which is the point: a device that was using the app over the
 *  network loses it the moment the network is closed, and the host's own app reconnects
 *  to loopback on its own. */
async function applyBinding(): Promise<void> {
	const hostname = bindHostname();
	if (server.hostname === hostname) return;
	try {
		await server.stop(true);
		// The socket this process just closed can still be holding the port for a moment.
		server = await serveWhenFree(hostname);
		boundPort = server.port ?? PORT;
	} catch (e) {
		// The old socket is already gone and there is nothing honest to fall back to.
		// Staying up would leave a process that looks alive and answers nobody, which
		// is the one outcome worse than stopping.
		fatal([
			`ChungusHub could not re-open its port on ${hostname}:${PORT}, so it is serving nobody.`,
			e instanceof Error ? e.message : String(e)
		]);
	}
	console.log(`  Network access ${security.isNetworkAccessEnabled() ? 'on' : 'off'}: listening on ${hostname}:${server.port}`);
}

// Editing these two files is how a machine with no browser on it is configured, so both
// are applied while the server runs rather than only at boot. A security switch needs
// exactly what its counterpart in Settings → Security already does; the device list
// needs nothing, since every gate reads it per request.
security.watchSecurityFile((change) => {
	if (change.networkAccess) rebindNetwork();
	if (change.tightened) kickAllSockets();
});
watchAllowlistFile();

const allowed = listAllowed();
console.log('');
console.log('  ChungusHub server running');
console.log(`  → http://localhost:${server.port}`);
console.log(`  → data:  ${DATA_DIR}`);
// Last thing on screen rather than scrolled past at the top: an unused line in the settings file
// and an environment variable quietly winning over one are both read here or nowhere.
if (CONFIG_NOTICES.length > 0 || CONFIG_OVERRIDES.length > 0) {
	console.log('');
	for (const line of [...CONFIG_NOTICES, ...CONFIG_OVERRIDES]) console.log(`  ${line}`);
}
console.log('');
if (!security.isNetworkAccessEnabled()) {
	console.log(`  Access: this machine only. The port is open on ${server.hostname} alone.`);
	console.log('  Open it up in Settings → Security → Network Access, or, with no browser');
	console.log(`  on this machine, set "networkAccessEnabled": true in ${SECURITY_PATH}`);
	console.log('  and save. It applies here without a restart.');
} else if (security.isIpAllowlistEnabled()) {
	console.log('  Access: this machine is always allowed. Other devices must be');
	console.log('  added to the allowlist (Settings → Security → Device Access).');
	if (allowed.length) console.log(`  Allowed IPs: ${allowed.join(', ')}`);
} else {
	console.log('  Access: IP allowlist is OFF. Any device on your network can connect.');
}
if (security.isPasswordEnabled()) console.log('  Password lock: on (localhost is exempt).');

// Pop the UI in the default browser, so a launch that IS somebody's whole launch feels like
// opening an app: the portable executable, and `bun run start` from source. "openBrowser": false
// turns it off, which is what a machine nobody is sitting at wants.
//
// Never under `bun --watch`, which is half of two-process dev: this file re-runs on every save,
// so it would be a tab per keystroke, and the app being worked on is Vite's port rather than
// this one. `vite.config.ts` reads the same setting and opens that instead.
const WATCHED = process.execArgv.some((flag) => flag === '--watch' || flag === '--hot');
if (OPEN_BROWSER && !WATCHED) {
	const url = `http://localhost:${server.port}`;
	const cmd =
		process.platform === 'win32'
			? ['cmd', '/c', 'start', '', url]
			: process.platform === 'darwin'
				? ['open', url]
				: ['xdg-open', url];
	try {
		Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore' });
	} catch {
		console.log(`  Could not open a browser automatically. Visit ${url}`);
	}
}
console.log('');
