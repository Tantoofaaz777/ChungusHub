/**
 * The Android app's keyboard, followed by the open chat. The shell resizes the page once per
 * movement and the chat takes its new place at once, with no motion of its own: a growing
 * page is resized as the keyboard starts down, and a shrinking one only once the keyboard has
 * arrived, so until then the chat is lifted there by a transform.
 */
import { flushSync } from 'svelte';

interface Move {
	/** Whether the keyboard will be up when it stops. */
	keyboard: boolean;
	/** CSS px the page is about to lose at the bottom; negative when it gets them back. */
	change: number;
}

export function installKeyboardSlide(): () => void {
	let stop = () => {};

	function follow(event: Event) {
		const { keyboard, change } = (event as CustomEvent<Move>).detail;
		stop();
		const tell = () => {
			window.ChungusAndroidClient?.setKeyboard?.(keyboard);
			flushSync();
		};
		const content = document.querySelector<HTMLElement>('.chat-content');
		const list = content?.querySelector<HTMLElement>('.message-list');
		if (!content || !list || !change) return tell();

		const height = list.clientHeight;
		const top = list.scrollTop;
		const lift = (y: number) => {
			content.style.transform = y ? `translateY(${-y}px)` : '';
			content.style.clipPath = y ? `inset(${y}px 0 0 0)` : '';
		};
		// The same lines stay over the composer through the resize, wherever the reader was.
		// Instant by name: the list scrolls smoothly by CSS, and a plain scrollTop write
		// would glide there in plain sight.
		const keepPlace = () => list.scrollTo({ top: top + height - list.clientHeight, behavior: 'instant' });
		let resized: () => void;

		if (change > 0) {
			// The navigation bar leaves first; the resize comes when the keyboard has arrived.
			tell();
			lift(change);
			resized = () => {
				keepPlace();
				lift(0);
			};
		} else {
			resized = () => {
				tell();
				keepPlace();
			};
		}
		window.addEventListener('resize', resized, { once: true });
		stop = () => {
			window.removeEventListener('resize', resized);
			lift(0);
		};
	}

	window.addEventListener('chungus-android-keyboard-slide', follow);
	return () => {
		stop();
		window.removeEventListener('chungus-android-keyboard-slide', follow);
	};
}
