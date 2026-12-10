import { describe, expect, test } from 'bun:test';
import { normalizeMobileLayout } from './mobile-layout';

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
