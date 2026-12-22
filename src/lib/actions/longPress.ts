/** How long a finger rests before the press counts as held. Past the tap rescue's own
 *  limit (services/tap-rescue), so a held button is never clicked for the reader. */
const HOLD_MS = 500;
/** Travel that makes the press a scroll instead. */
const SLOP = 8;

/**
 * Press and hold on any button inside the node, as `{@attach longPressButtons(open)}`.
 *
 * The press is matched to a button by position rather than by event target, so a disabled
 * one can be held too; it needs `pointer-events: none` for its presses to reach the node.
 */
export function longPressButtons(onHold: () => void) {
	return (node: HTMLElement) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let origin: { x: number; y: number } | null = null;

		const swallow = (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
		};
		// The release of a hold must not click anything: not the button, and not the backdrop
		// of whatever the hold opened under the finger. Listening on the window, ahead of
		// both, until the next press.
		const release = () => {
			window.removeEventListener('click', swallow, true);
			window.removeEventListener('pointerdown', release, true);
		};
		const fire = () => {
			origin = null;
			window.addEventListener('click', swallow, true);
			window.addEventListener('pointerdown', release, true);
			onHold();
		};

		const stop = () => { clearTimeout(timer); origin = null; };
		const down = (event: PointerEvent) => {
			stop();
			if (!event.isPrimary || event.button !== 0) return;
			const onButton = [...node.querySelectorAll('button')].some((button) => {
				const box = button.getBoundingClientRect();
				return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
			});
			if (!onButton) return;
			origin = { x: event.clientX, y: event.clientY };
			timer = setTimeout(fire, HOLD_MS);
		};
		const move = (event: PointerEvent) => {
			if (origin && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > SLOP) stop();
		};
		// Android raises its context menu on a hold.
		const menu = (event: Event) => event.preventDefault();

		node.addEventListener('pointerdown', down);
		node.addEventListener('pointermove', move);
		node.addEventListener('pointerup', stop);
		node.addEventListener('pointercancel', stop);
		node.addEventListener('pointerleave', stop);
		node.addEventListener('scroll', stop);
		node.addEventListener('contextmenu', menu);
		return () => {
			stop();
			release();
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', stop);
			node.removeEventListener('pointercancel', stop);
			node.removeEventListener('pointerleave', stop);
			node.removeEventListener('scroll', stop);
			node.removeEventListener('contextmenu', menu);
		};
	};
}
