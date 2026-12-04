import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
const identity = <T>(value: T) => value;
(globalThis as any).$state = Object.assign(identity, { raw: identity, snapshot: structuredClone });
(globalThis as any).$derived = Object.assign(identity, { by: (fn: () => unknown) => fn() });
const realTransport = { ...await import('#lib/services/transport.ts') };
afterAll(() => { mock.module('#lib/services/transport.ts', () => realTransport); });
let reads: { key: string; resolve: (raw: string | null) => void; reject: (error: Error) => void }[] = [];
let writes: string[] = [];
mock.module('#lib/services/transport.ts', () => ({ ...realTransport, dbRpc: async (method: string, args: unknown[]) => {
	if (method === 'getSetting') return new Promise((resolve, reject) => reads.push({ key: String(args[0]), resolve, reject }));
	if (method === 'setSetting') { writes.push(String(args[0])); return; }
	if (method === 'deleteConnectionCredentials') return;
	throw new Error(`Unexpected test RPC: ${method}`);
} }));
const { generalSettingsStore } = await import('./general-settings.svelte');
const { personaStore } = await import('./persona.svelte');
const { connectionStore, THREADS_SUMMARY_POINT } = await import('./connections.svelte');
const { libraryViewPrefs, personasViewPrefs } = await import('./browseViewPrefs.svelte');
const instantiate = <T extends object>(store: T): T => new (store.constructor as { new(): T })();
const settle = async () => { for (let i = 0; i < 35; i++) await Promise.resolve(); };
beforeEach(() => { reads = []; writes = []; });

test('character and persona preferences use two columns for old settings and restore saved column choices', async () => {
	for (const template of [libraryViewPrefs, personasViewPrefs]) {
		const store = Reflect.construct(template.constructor, ['grid-columns-test']) as typeof template;
		const legacy = store.syncReload();
		reads.shift()!.resolve(JSON.stringify({ viewMode: 'grid', cardSize: 5, sort: 'oldest', perPage: 25 }));
		await legacy;
		expect(store.gridColumns).toBe(2);
		expect(store.viewMode).toBe('grid');
		expect(store.sort).toBe('oldest');
		expect(store.perPage).toBe(25);
		const saved = store.syncReload();
		reads.shift()!.resolve(JSON.stringify({ viewMode: 'grid', gridColumns: 3 }));
		await saved;
		expect(store.gridColumns).toBe(3);
	}
});

test('a general-settings reload cannot undo a newly saved chat preference', async () => {
	const store = instantiate(generalSettingsStore), stale = JSON.stringify(store.settings);
	const read = store.syncReload(); store.setDoubleClickToEdit(true); await settle();
	expect(writes).toEqual(['generalSettings']); reads[0].resolve(stale); await read;
	expect(store.settings.doubleClickToEdit).toBe(true);
});

test('message sending keeps automatic replies for old settings and persists the opt-in', async () => {
	const store = instantiate(generalSettingsStore);
	const legacy = store.syncReload();
	reads.shift()!.resolve(JSON.stringify({ saveDrafts: true }));
	await legacy;
	expect(store.settings.sendWithoutReply).toBe(false);
	store.setSendWithoutReply(true);
	await settle();
	expect(writes).toEqual(['generalSettings']);
	const saved = store.syncReload();
	reads.shift()!.resolve(JSON.stringify({ sendWithoutReply: true }));
	await saved;
	expect(store.settings.sendWithoutReply).toBe(true);
});

test('an active-persona reload cannot restore the previous selection after a save', async () => {
	const store = instantiate(personaStore); store.activeId = 'old';
	const read = store.syncReload(); store.setActive('new'); await settle();
	reads[0].resolve('old'); await read; expect(store.activeId).toBe('new');
});

test('a routing read failure cannot publish half of a connections snapshot', async () => {
	const store = instantiate(connectionStore);
	const initialConnections = store.connections, initialAssignments = store.assignments;
	const load = (store as any).load() as Promise<void>; const failed = load.catch(error => error);
	reads[0].resolve(JSON.stringify([{ id: 'remote', name: 'Remote' }])); await settle();
	expect(reads).toHaveLength(2); reads[1].reject(new Error('routing offline'));
	expect(await failed).toEqual(new Error('routing offline'));
	expect(store.connections).toBe(initialConnections); expect(store.assignments).toBe(initialAssignments);
});

test('NanoGPT reloads saved sampling omissions and keeps legacy connections enabled by default', async () => {
	const store = instantiate(connectionStore);
	const reload = (store as any).load() as Promise<void>;
	reads.shift()!.resolve(JSON.stringify([
		{ id: 'configured', provider: 'nanogpt', disabledSamplingParams: ['seed', 'top_p', 'temperature'], generation: { sendTemperature: false, topP: 0.8 } },
		{ id: 'legacy', provider: 'nanogpt' }
	]));
	await settle();
	reads.shift()!.resolve(null);
	await reload;
	expect(store.get('configured')).toMatchObject({
		disabledSamplingParams: ['top_p', 'seed'], generation: { sendTemperature: false, topP: 0.8 }
	});
	expect(store.get('legacy')).toMatchObject({ disabledSamplingParams: [], generation: { sendTemperature: true } });
});

test('saved connection order keeps routing intact and tolerates added or deleted connections', async () => {
	const store = instantiate(connectionStore);
	const load = (store as any).load() as Promise<void>;
	reads.shift()!.resolve(JSON.stringify([{ id: 'first' }, { id: 'second' }, { id: 'third' }]));
	await settle();
	reads.shift()!.resolve(null);
	await load;
	const ids = () => store.orderedConnections.map(connection => connection.id);
	expect(ids()).toEqual(['first', 'second', 'third']);

	store.reorder(['third', 'missing', 'third', 'first']);
	await settle();
	expect(ids()).toEqual(['third', 'first', 'second']);
	expect(store.connectionFor('primary')?.id).toBe('first');
	expect(writes).toEqual(['connectionOrder']);

	const reload = (store as any).loadOrder() as Promise<void>;
	reads.shift()!.resolve(JSON.stringify(['second', 'deleted', 'first', 'first']));
	await reload;
	expect(ids()).toEqual(['second', 'first', 'third']);
	expect(store.connectionFor('primary')?.id).toBe('first');
});

test('Threads summaries follow the feed by default and can route to a different connection', async () => {
	const store = instantiate(connectionStore);
	const load = (store as any).load() as Promise<void>;
	reads[0].resolve(JSON.stringify([{ id: 'primary' }, { id: 'feed' }, { id: 'summary' }]));
	await settle();
	reads[1].resolve(JSON.stringify({ primary: 'primary', threads: 'feed' }));
	await load;
	const target = { engine: THREADS_SUMMARY_POINT };
	expect(store.assignmentFor(THREADS_SUMMARY_POINT)).toBe('');
	expect(store.connectionFor(target)?.id).toBe('feed');
	store.setAssignment('threads', 'primary');
	expect(store.connectionFor(target)?.id).toBe('primary');
	store.setAssignment('threads', 'feed');
	store.setAssignment(THREADS_SUMMARY_POINT, 'summary');
	expect(store.connectionFor(target)?.id).toBe('summary');
	expect(store.connectionFor({ engine: 'threads' })?.id).toBe('feed');
	expect(store.assignedPoints('summary')).toEqual([THREADS_SUMMARY_POINT]);
	store.setAssignment(THREADS_SUMMARY_POINT, '');
	expect(store.connectionFor(target)?.id).toBe('feed');
	store.setAssignment(THREADS_SUMMARY_POINT, 'summary');
	store.remove('summary');
	expect(store.assignmentFor(THREADS_SUMMARY_POINT)).toBe('');
	expect(store.connectionFor(target)?.id).toBe('feed');
	await settle();
});
