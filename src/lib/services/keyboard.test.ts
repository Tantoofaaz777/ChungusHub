import { describe, test, expect, afterEach } from 'bun:test';
import { watchKeyboard } from './keyboard.ts';

const realWindow = (globalThis as { window?: unknown }).window;
const realDocument = (globalThis as { document?: unknown }).document;
afterEach(() => {
	Object.assign(globalThis, { window: realWindow, document: realDocument });
});

function page() {
	const window = Object.assign(new EventTarget(), {
		innerWidth: 400,
		innerHeight: 800,
		ChungusAndroidClient: undefined as { keyboardVisible?: boolean } | undefined
	});
	const document = { activeElement: null as { tagName: string } | null };
	Object.assign(globalThis, { window, document });
	const seen: boolean[] = [];
	const stop = watchKeyboard((open) => seen.push(open));
	const at = (height: number, event = 'resize') => {
		window.innerHeight = height;
		window.dispatchEvent(new Event(event));
		return seen.at(-1);
	};
	return { window, document, at, stop };
}

describe('watchKeyboard', () => {
	test('a closed keyboard counts as closed while the cursor stays in the field', () => {
		const { document, at } = page();
		document.activeElement = { tagName: 'TEXTAREA' };
		expect(at(500)).toBe(true);
		expect(at(800)).toBe(false);
	});

	test('a shorter page with nothing being typed is not a keyboard', () => {
		const { at } = page();
		expect(at(500)).toBe(false);
	});

	test('the Android app is believed over the height', () => {
		const { window, at } = page();
		window.ChungusAndroidClient = { keyboardVisible: true };
		expect(at(800, 'chungus-android-keyboard')).toBe(true);
		window.ChungusAndroidClient = { keyboardVisible: false };
		expect(at(500, 'chungus-android-keyboard')).toBe(false);
	});
});
