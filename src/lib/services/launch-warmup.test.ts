import { describe, expect, test } from 'bun:test';
import { WARM_PARALLEL, warmThumbnails, within } from './launch-warmup';

describe('warmThumbnails', () => {
	test('asks once for each address, a few at a time', async () => {
		const asked: string[] = [];
		let running = 0;
		let most = 0;
		const urls = Array.from({ length: 10 }, (_, i) => `/t/${i}`);
		await warmThumbnails([...urls, '/t/0'], async (url) => {
			asked.push(url);
			most = Math.max(most, ++running);
			await Promise.resolve();
			running--;
		});
		expect(asked).toEqual(urls);
		expect(most).toBe(WARM_PARALLEL);
	});

	test('a failed picture does not stop the others', async () => {
		const asked: string[] = [];
		await warmThumbnails(['a', 'b', 'c', 'd', 'e'], async (url) => {
			asked.push(url);
			if (url === 'a') throw new Error('gone');
		});
		expect(asked).toEqual(['a', 'b', 'c', 'd', 'e']);
	});
});

describe('within', () => {
	test('waits for all of the work, failures included', async () => {
		let done = false;
		await within(60_000, [Promise.reject(new Error('gone')), Promise.resolve().then(() => { done = true; })]);
		expect(done).toBe(true);
	});

	test('stops waiting at the cap', async () => {
		await within(10, [new Promise(() => {})]);
	});

	test('a cap already spent is no wait', async () => {
		await within(-500, [new Promise(() => {})]);
	});
});
