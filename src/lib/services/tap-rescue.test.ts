import { afterEach, describe, expect, test } from 'bun:test';
import { ECHO_MS, installTapRescue, LONG_PRESS_MS } from './tap-rescue';

/** A fake document and control: the rescue's contract is the events and the click call;
 * real hit testing and the engine's own tap slop were measured on the phone. */
function fixture(kind: 'button' | 'input' = 'button') {
	const win = new EventTarget();
	const doc = Object.assign(new EventTarget(), { defaultView: win, documentElement: { contains: () => true } });
	let clicks = 0;
	const control = {
		isConnected: true, disabled: false, tagName: kind.toUpperCase(),
		getAttribute: () => null,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 40 }),
		closest(selector: string) {
			if (kind === 'input') return selector.includes('input') ? control : null;
			return selector.includes('button') && !selector.includes('input') ? control : null;
		},
		click() { clicks++; }
	};
	const cleanup = installTapRescue(doc as unknown as Document);
	function pointer(type: string, x: number, y: number, time: number, extra: Record<string, unknown> = {}) {
		const event = new Event(type);
		Object.assign(event, { pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, ...extra });
		Object.defineProperty(event, 'target', { value: control });
		Object.defineProperty(event, 'timeStamp', { value: time });
		doc.dispatchEvent(event);
	}
	const browserClick = () => doc.dispatchEvent(new Event('click'));
	const wait = () => new Promise((resolve) => setTimeout(resolve, ECHO_MS + 30));
	return { doc, pointer, browserClick, wait, clicks: () => clicks, cleanup };
}

let cleanups: (() => void)[] = [];
afterEach(() => { cleanups.forEach((c) => c()); cleanups = []; });
function make(kind?: 'button' | 'input') { const f = fixture(kind); cleanups.push(f.cleanup); return f; }

describe('tap rescue', () => {
	test('a drifting tap the browser made no click of still activates the control', async () => {
		const f = make();
		f.pointer('pointerdown', 50, 20, 0);
		f.pointer('pointerup', 61, 22, 140);
		await f.wait();
		expect(f.clicks()).toBe(1);
	});

	test("the browser's own click wins: nothing fires twice", async () => {
		const f = make();
		f.pointer('pointerdown', 50, 20, 0);
		f.pointer('pointerup', 52, 21, 120);
		f.browserClick();
		await f.wait();
		expect(f.clicks()).toBe(0);
	});

	test('a cancelled press (a real scroll) is left alone', async () => {
		const f = make();
		f.pointer('pointerdown', 50, 20, 0);
		f.pointer('pointercancel', 50, 60, 80);
		await f.wait();
		expect(f.clicks()).toBe(0);
	});

	test('a long press, a drag and a lift outside the control are left alone', async () => {
		const f = make();
		f.pointer('pointerdown', 50, 20, 0);
		f.pointer('pointerup', 51, 20, LONG_PRESS_MS + 10);
		f.pointer('pointerdown', 50, 20, 1000);
		f.pointer('pointerup', 50, 39 + 30, 1100);
		f.pointer('pointerdown', 95, 20, 2000);
		f.pointer('pointerup', 110, 20, 2100);
		await f.wait();
		expect(f.clicks()).toBe(0);
	});

	test('mouse presses and text fields are never touched', async () => {
		const f = make();
		f.pointer('pointerdown', 50, 20, 0, { pointerType: 'mouse' });
		f.pointer('pointerup', 60, 20, 100, { pointerType: 'mouse' });
		const g = make('input');
		g.pointer('pointerdown', 50, 20, 0);
		g.pointer('pointerup', 60, 20, 100);
		await f.wait();
		expect(f.clicks()).toBe(0);
		expect(g.clicks()).toBe(0);
	});
});
