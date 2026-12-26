/**
 * Whether the on-screen keyboard is up. A focused field says nothing about it: Android
 * closes the keyboard and leaves the cursor where it was. The Android app knows and says
 * so; anywhere else it is read off the height the keyboard takes from the page.
 */

/** Less than this is a browser's own toolbar coming and going, not a keyboard. */
const KEYBOARD_MIN_HEIGHT = 150;

function typing(): boolean {
	const field = document.activeElement as HTMLElement | null;
	return !!field && (field.tagName === 'TEXTAREA' || field.tagName === 'INPUT' || field.isContentEditable);
}

export function watchKeyboard(report: (open: boolean) => void): () => void {
	const viewport = window.visualViewport;
	// The tallest the page has been at this width; a turned phone starts over.
	let width = 0;
	let tallest = 0;
	const read = () => {
		const native = window.ChungusAndroidClient?.keyboardVisible;
		if (native !== undefined) return report(native);
		const height = viewport?.height ?? window.innerHeight;
		if (window.innerWidth !== width) {
			width = window.innerWidth;
			tallest = 0;
		}
		tallest = Math.max(tallest, height, window.innerHeight);
		report(typing() && tallest - height > KEYBOARD_MIN_HEIGHT);
	};
	const events = ['resize', 'focusin', 'focusout', 'chungus-android-keyboard', 'chungus-android-ready'];
	for (const name of events) window.addEventListener(name, read);
	viewport?.addEventListener('resize', read);
	read();
	return () => {
		for (const name of events) window.removeEventListener(name, read);
		viewport?.removeEventListener('resize', read);
	};
}
