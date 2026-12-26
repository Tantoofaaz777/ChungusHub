import { expect, test } from 'bun:test';
import { BUSY_LINE, IDLE_LINE, REPLY_LINE, announceReply, whileGenerating } from './host-activity.ts';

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

test('a reply is announced on one line, and only to a hosting app', () => {
	const said: string[] = [];
	const reply = { chatId: 'c1', name: 'Lila\nTwo', ok: true };
	announceReply(reply, false, (line) => said.push(line));
	expect(said).toEqual([]);
	announceReply(reply, true, (line) => said.push(line));
	expect(said).toHaveLength(1);
	expect(said[0].includes('\n')).toBe(false);
	expect(JSON.parse(said[0].slice(REPLY_LINE.length))).toEqual(reply);
});
