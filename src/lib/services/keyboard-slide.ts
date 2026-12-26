/**
 * The Android app's keyboard, followed by the open chat. Resizing the page on every frame
 * relaid the whole transcript each time and stuttered, so the page is resized once and the
 * movement is only a transform over it: before the resize when the keyboard comes up,
 * after it when the keyboard goes down, so what the transform uncovers is always page.
 */
import { flushSync } from 'svelte';

/** Android's own keyboard curve. */
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

interface Slide {
	/** Whether the keyboard will be up when it stops. */
	keyboard: boolean;
	/** CSS px the page is about to lose at the bottom; negative when it gets them back. */
	change: number;
	duration: number;
}

export function installKeyboardSlide(): () => void {
	let stop = () => {};

	function slide(event: Event) {
		const { keyboard, change, duration } = (event as CustomEvent<Slide>).detail;
		stop();
		const tell = () => {
			window.ChungusAndroidClient?.setKeyboard?.(keyboard);
			flushSync();
		};
		const content = document.querySelector<HTMLElement>('.chat-content');
		const list = content?.querySelector<HTMLElement>('.message-list');
		if (!content || !list || !change) return tell();

		const bottom = content.getBoundingClientRect().bottom;
		const height = list.clientHeight;
		const top = list.scrollTop;
		let animation: Animation | undefined;
		const run = (from: number, to: number) => {
			const frame = (y: number) => ({ transform: `translateY(${y}px)`, clipPath: `inset(${-y}px 0 0 0)` });
			animation = content.animate([frame(from), frame(to)], { duration, easing: EASING, fill: 'forwards' });
		};
		// The same lines stay over the composer through the resize, wherever the reader was.
		// Instant by name: the list scrolls smoothly by CSS, and a plain scrollTop write
		// would glide there in plain sight.
		const keepPlace = () => list.scrollTo({ top: top + height - list.clientHeight, behavior: 'instant' });
		let resized: () => void;

		if (change > 0) {
			// The navigation bar leaves first; the resize comes when the keyboard has arrived.
			tell();
			const after = content.getBoundingClientRect().bottom;
			run(bottom - after, -change);
			resized = () => {
				keepPlace();
				animation?.cancel();
			};
		} else {
			resized = () => {
				tell();
				const after = content.getBoundingClientRect().bottom;
				keepPlace();
				run(bottom - after, 0);
				void animation?.finished.then((done) => done.cancel(), () => {});
			};
		}
		window.addEventListener('resize', resized, { once: true });
		stop = () => {
			window.removeEventListener('resize', resized);
			animation?.cancel();
		};
	}

	window.addEventListener('chungus-android-keyboard-slide', slide);
	return () => {
		stop();
		window.removeEventListener('chungus-android-keyboard-slide', slide);
	};
}
