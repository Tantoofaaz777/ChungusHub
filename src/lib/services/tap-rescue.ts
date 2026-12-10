/**
 * Tap rescue: a press on a control that ends on that same control activates it, even when
 * the browser declined to make it a click.
 *
 * Recorded on the phone, a tap that had to be made twice was never the app ignoring it. A
 * thumb comes down, rolls a few pixels and lifts: past the engine's tap slop (about 10 CSS
 * px on Android, held for a normal 100-200 ms) the press ends in a pointerup and no click,
 * so the button stays as it was and the reader presses again, more carefully. That slop
 * exists to tell a tap from the start of a scroll, but a scroll that never happened (no
 * pointercancel, nothing moved) was a tap.
 *
 * So for touch only: a primary press that began on a control, stayed within RESCUE_SLOP,
 * lasted under LONG_PRESS_MS, was not cancelled, and lifted inside the same control's box,
 * gets that control's click if the browser has not delivered one within ECHO_MS. The
 * browser's own click, when it comes, always wins and the rescue stands down, so nothing
 * fires twice. The rescued click is a plain `element.click()`, the same activation a
 * keyboard gives the control, so every component's existing click handler runs unchanged.
 *
 * Left alone: text fields, selects and ranges (their own gestures), a press that turned into
 * a long press (context menus open there; `contextPress` also fires at 500 ms) or a drag,
 * disabled controls, and anything under `[data-no-tap-rescue]`.
 * Mouse, pen and keyboard input never reach any of this.
 */

/** Travel past which a press is no longer a tap even for us: a deliberate drag. */
export const RESCUE_SLOP = 24;
/** A press held this long was a long press, whatever happens on release. */
export const LONG_PRESS_MS = 450;
/** How long after the release the browser's own click may still arrive. */
export const ECHO_MS = 90;

const CONTROL = 'button, [role="button"], [role="tab"], [role="option"], [role="menuitem"], summary, a[href]';
const EXCLUDED = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [data-no-tap-rescue]';

type Press = { id: number; control: HTMLElement; x: number; y: number; time: number; clicked: boolean };

function controlOf(target: EventTarget | null): HTMLElement | null {
	if (!target || typeof (target as Element).closest !== 'function') return null;
	const element = target as Element;
	if (element.closest(EXCLUDED)) return null;
	const control = element.closest(CONTROL) as HTMLElement | null;
	if (!control || (control as HTMLButtonElement).disabled || control.getAttribute('aria-disabled') === 'true') return null;
	return control;
}

export function installTapRescue(doc: Document): () => void {
	const win = doc.defaultView;
	if (!win) return () => {};
	let press: Press | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function down(event: PointerEvent) {
		clearTimeout(timer);
		press = null;
		if (event.pointerType !== 'touch' || !event.isPrimary) return;
		const control = controlOf(event.target);
		if (control) press = { id: event.pointerId, control, x: event.clientX, y: event.clientY, time: event.timeStamp, clicked: false };
	}

	function drop() {
		clearTimeout(timer);
		press = null;
	}

	function cancel(event: PointerEvent) {
		if (press?.id === event.pointerId) drop();
	}

	function up(event: PointerEvent) {
		const current = press;
		if (!current || current.id !== event.pointerId) return;
		const travel = Math.hypot(event.clientX - current.x, event.clientY - current.y);
		if (event.timeStamp - current.time >= LONG_PRESS_MS || travel > RESCUE_SLOP) { drop(); return; }
		const box = current.control.getBoundingClientRect();
		if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) { drop(); return; }
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (press !== current) return;
			press = null;
			if (current.clicked || !current.control.isConnected || controlOf(current.control) !== current.control) return;
			current.control.click();
		}, ECHO_MS);
	}

	function click() {
		// The browser made its own click: whatever it landed on, the press is answered.
		if (press) press.clicked = true;
	}

	// Only the press's own surroundings moving makes it a scroll: a transcript following a
	// streaming reply scrolls all the time, and must not disarm a tap on the header.
	function scroll(event: Event) {
		if (!press) return;
		const scroller = event.target === doc ? doc.documentElement : event.target;
		if (scroller && typeof (scroller as Node).contains === 'function' && (scroller as Node).contains(press.control)) drop();
	}

	const capture = { capture: true, passive: true };
	doc.addEventListener('pointerdown', down, capture);
	doc.addEventListener('pointerup', up, capture);
	doc.addEventListener('pointercancel', cancel, capture);
	doc.addEventListener('click', click, capture);
	doc.addEventListener('contextmenu', drop, capture);
	doc.addEventListener('scroll', scroll, capture);
	win.addEventListener('blur', drop);
	return () => {
		drop();
		doc.removeEventListener('pointerdown', down, true);
		doc.removeEventListener('pointerup', up, true);
		doc.removeEventListener('pointercancel', cancel, true);
		doc.removeEventListener('click', click, true);
		doc.removeEventListener('contextmenu', drop, true);
		doc.removeEventListener('scroll', scroll, true);
		win.removeEventListener('blur', drop);
	};
}
