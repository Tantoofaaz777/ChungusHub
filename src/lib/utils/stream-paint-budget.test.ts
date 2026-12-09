import { describe, expect, test } from 'bun:test';
import { MAX_INTERVAL_MS, MIN_INTERVAL_MS, PaintBudget } from './stream-paint-budget';

/** A budget whose "next task" runs only when the test says the flush is over. */
function manual() {
	const queued: (() => void)[] = [];
	const budget = new PaintBudget((run) => { queued.push(run); });
	return { budget, endFlush() { for (const run of queued.splice(0)) run(); } };
}

describe('stream paint budget', () => {
	test('a fresh reply repaints at the old fixed interval', () => {
		expect(new PaintBudget().delay()).toBe(MIN_INTERVAL_MS);
	});

	test('cheap repaints (a desktop, a short reply) never slow the stream down', () => {
		const { budget, endFlush } = manual();
		for (let i = 0; i < 20; i++) { budget.record(10); endFlush(); }
		expect(budget.delay()).toBe(MIN_INTERVAL_MS);
	});

	test('expensive repaints are spaced to four times their cost', () => {
		const { budget, endFlush } = manual();
		for (let i = 0; i < 40; i++) { budget.record(30); endFlush(); }
		expect(budget.delay()).toBe(120);
	});

	test('the interval is capped so text still visibly flows', () => {
		const { budget, endFlush } = manual();
		for (let i = 0; i < 40; i++) { budget.record(400); endFlush(); }
		expect(budget.delay()).toBe(MAX_INTERVAL_MS);
	});

	test('body and reasoning rendered in one flush count as one repaint', () => {
		const { budget, endFlush } = manual();
		budget.record(20);
		budget.record(15);
		endFlush();
		expect(budget.delay()).toBe(140);
	});

	test('one slow repaint moves the interval only part of the way, then it recovers', () => {
		const { budget, endFlush } = manual();
		for (let i = 0; i < 40; i++) { budget.record(10); endFlush(); }
		budget.record(60); endFlush();
		expect(budget.delay()).toBe(100); // 10 + 0.3 × (60 − 10) = 25 ms, × 4
		for (let i = 0; i < 10; i++) { budget.record(10); endFlush(); }
		expect(budget.delay()).toBe(MIN_INTERVAL_MS);
	});

	test('reset gives the next reply a clean start', () => {
		const { budget, endFlush } = manual();
		for (let i = 0; i < 40; i++) { budget.record(100); endFlush(); }
		budget.reset();
		expect(budget.delay()).toBe(MIN_INTERVAL_MS);
	});

	test('nonsense costs are ignored', () => {
		const { budget, endFlush } = manual();
		budget.record(Number.NaN); budget.record(-5); endFlush();
		expect(budget.delay()).toBe(MIN_INTERVAL_MS);
	});
});
