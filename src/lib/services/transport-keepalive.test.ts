import { afterEach, describe, expect, test } from 'bun:test';
import { leavesPageAlive } from './transport';

const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
function page(state: 'visible' | 'hidden') {
	Object.defineProperty(globalThis, 'document', { value: { visibilityState: state }, configurable: true });
}
afterEach(() => {
	if (original) Object.defineProperty(globalThis, 'document', original);
	else delete (globalThis as { document?: unknown }).document;
});

describe('writes sent while the page goes away', () => {
	test('a hidden page asks the browser to finish the request', () => {
		page('hidden');
		expect(leavesPageAlive('{"content":"half a sentence"}')).toBe(true);
	});
	test('a visible page does not, so ordinary writes behave as before', () => {
		page('visible');
		expect(leavesPageAlive('{"content":"x"}')).toBe(false);
	});
	test('a body too large for keepalive is sent normally instead of being rejected', () => {
		page('hidden');
		expect(leavesPageAlive('x'.repeat(30_000))).toBe(false);
	});
	test('a request with no body never opts in', () => {
		page('hidden');
		expect(leavesPageAlive(undefined)).toBe(false);
	});
});
