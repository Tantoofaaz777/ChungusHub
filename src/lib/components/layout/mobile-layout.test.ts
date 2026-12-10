import { describe, expect, test } from 'bun:test';
import { KeyboardWatch, normalizeMobileLayout } from './mobile-layout';

describe('mobile layout preference', () => {
	test('defaults to the classic layout when nothing valid is stored', () => {
		expect(normalizeMobileLayout(null).beta).toBe(false);
		expect(normalizeMobileLayout({}).beta).toBe(false);
		expect(normalizeMobileLayout({ beta: 'yes' }).beta).toBe(false);
	});

	test('keeps a stored choice', () => {
		expect(normalizeMobileLayout({ beta: true }).beta).toBe(true);
		expect(normalizeMobileLayout({ beta: false }).beta).toBe(false);
	});
});

describe('on-screen keyboard watch', () => {
	test('reports the keyboard opening and closing from the viewport height', () => {
		const watch = new KeyboardWatch();
		expect(watch.update(400, 800)).toBe(null);
		expect(watch.update(400, 760)).toBe(null); // a browser bar, not a keyboard
		expect(watch.update(400, 480)).toBe('opened');
		expect(watch.update(400, 470)).toBe(null);
		expect(watch.update(400, 800)).toBe('closed');
	});

	test('a new width starts over instead of reading the rotation as a keyboard', () => {
		const watch = new KeyboardWatch();
		watch.update(400, 800);
		expect(watch.update(800, 400)).toBe(null);
		expect(watch.open).toBe(false);
		expect(watch.update(800, 200)).toBe('opened');
	});
});
