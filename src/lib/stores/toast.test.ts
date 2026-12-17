import { afterEach, expect, test } from 'bun:test';

const identity = <T>(value: T) => value;
(globalThis as any).$state = identity;
const { toastStore } = await import('./toast.svelte');
const store = new (toastStore.constructor as { new(): typeof toastStore })();
afterEach(() => { for (const toast of [...store.toasts]) store.remove(toast.id); });

test('optional navigation keeps separate destinations and updates folded callbacks', () => {
	let opened = '';
	store.info('Create a memory', { key: 'a', label: 'Open Chat Memory', open: () => { opened = 'old'; } });
	store.info('Create a memory', { key: 'b', label: 'Open Chat Memory', open: () => { opened = 'b'; } });
	store.info('Create a memory', { key: 'a', label: 'Open Chat Memory', open: () => { opened = 'new'; } });
	store.info('Create a memory');
	expect(store.toasts).toHaveLength(3);
	expect(store.toasts[0].count).toBe(2);
	store.toasts[0].link?.open(); expect(opened).toBe('new');
	store.toasts[1].link?.open(); expect(opened).toBe('b');
	expect(store.toasts[2].link).toBeUndefined();
});

test('a written explanation reaches the screen whole', () => {
	const reason = 'it is a SillyTavern preset, which ChungusHub does not read. The prompt system here is a different shape, so a preset is rebuilt in the Prompt Builder rather than converted.';
	store.failed('import "voyage.json"', new Error(reason));
	expect(store.toasts[0].message).toBe(`Couldn't import "voyage.json": ${reason.slice(0, -1)}`);
});

test('a held toast stays until released', async () => {
	const realSet = globalThis.setTimeout;
	const stays: number[] = [];
	globalThis.setTimeout = ((fn: () => void, ms: number) => { stays.push(ms); return realSet(fn, ms); }) as typeof setTimeout;
	try {
		store.error('short');
		store.error('x'.repeat(200));
		store.hold(store.toasts[1].id);
		store.release(store.toasts[1].id);
		expect(stays).toEqual([7000, 12000, 12000]);
	} finally {
		globalThis.setTimeout = realSet;
	}
});
