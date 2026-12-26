import { expect, test } from 'bun:test';
import { BUSY_LINE, IDLE_LINE, whileGenerating } from './host-activity.ts';

test('idle is announced only when the last generation ends, failed ones included', async () => {
	const said: string[] = [];
	const say = (line: string) => said.push(line);
	const first = Promise.withResolvers<void>();
	const second = Promise.withResolvers<void>();
	const a = whileGenerating(() => first.promise, true, say);
	const b = whileGenerating(() => second.promise, true, say);
	first.reject(new Error('provider failed'));
	await expect(a).rejects.toThrow('provider failed');
	expect(said).toEqual([BUSY_LINE, BUSY_LINE]);
	second.resolve();
	await b;
	expect(said).toEqual([BUSY_LINE, BUSY_LINE, IDLE_LINE]);
});

test('says nothing outside a hosting app', async () => {
	const said: string[] = [];
	await whileGenerating(async () => 1, false, (line) => said.push(line));
	expect(said).toEqual([]);
});
