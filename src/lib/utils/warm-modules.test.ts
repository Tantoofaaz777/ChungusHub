import { describe, expect, test } from 'bun:test';
import { warmModules } from './warm-modules.ts';

const now = (run: () => void) => run();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('warmModules', () => {
	test('loads each module in order, one at a time', async () => {
		const log: string[] = [];
		const loader = (name: string) => async () => {
			log.push(`start ${name}`);
			await settle();
			log.push(`end ${name}`);
		};
		warmModules([loader('a'), loader('b')], now);
		await settle(); await settle(); await settle();
		expect(log).toEqual(['start a', 'end a', 'start b', 'end b']);
	});

	test('a failed load does not stop the rest', async () => {
		const loaded: string[] = [];
		warmModules([async () => { throw new Error('offline'); }, async () => { loaded.push('b'); }], now);
		await settle();
		expect(loaded).toEqual(['b']);
	});

	test('stopping skips what is left', async () => {
		const loaded: string[] = [];
		let run = () => {};
		const stop = warmModules([async () => { loaded.push('a'); }], (r) => { run = r; });
		stop();
		run();
		await settle();
		expect(loaded).toEqual([]);
	});
});
