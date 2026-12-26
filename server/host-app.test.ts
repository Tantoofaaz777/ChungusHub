import { expect, test } from 'bun:test';
import { fromHostApp } from './host-app.ts';

test('without a token every request passes', () => {
	expect(fromHostApp(null, '')).toBe(true);
});

test('with a token only the matching cookie passes', () => {
	expect(fromHostApp('chungus_app=secret', 'secret')).toBe(true);
	expect(fromHostApp('other=1; chungus_app=secret', 'secret')).toBe(true);
	expect(fromHostApp(null, 'secret')).toBe(false);
	expect(fromHostApp('chungus_app=wrong!', 'secret')).toBe(false);
	expect(fromHostApp('chungus_app=secretlonger', 'secret')).toBe(false);
	expect(fromHostApp('not_chungus_app=secret', 'secret')).toBe(false);
});
