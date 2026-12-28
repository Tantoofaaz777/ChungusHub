import type { Action } from 'svelte/action';
import {
	reducedMotion, screenShift, SCREEN_DROP_MS,
	SURFACE_ENTER_MS, SURFACE_EXIT_MS, SURFACE_OFFSET, SURFACE_EASING
} from './surface-motion';

/** Open or not; and, for a touch screen, the edge it drops from or leaves by (-1 top, 1
 *  bottom, read as the motion starts; 0 keeps the plain rise). */
export type RetainedPanelParam = boolean | { active: boolean; drop?: () => number };

/** Hide after the outro, without unmounting children or delaying activity/inert state. */
export const retainedPanel: Action<HTMLElement, RetainedPanelParam> = (node, initial) => {
	const style = node.ownerDocument.defaultView?.getComputedStyle(node);
	const opacity = style?.opacity ?? '1';
	const transform = style?.transform && style.transform !== 'none' ? style.transform : '';
	const openFrame = { opacity, transform: transform || 'none' };
	const closedFrame = { opacity: '0', transform: `${transform} translateY(${SURFACE_OFFSET}px)` };
	const edgeFrame = (shift: number) => ({ opacity, transform: `${transform} translateY(${shift}%)` });
	let drop: (() => number) | undefined;
	let active: boolean | undefined;
	let animation: Animation | null = null;
	let revision = 0;
	let destroyed = false;

	function update(param: RetainedPanelParam) {
		const next = typeof param === 'boolean' ? param : param.active;
		drop = typeof param === 'boolean' ? undefined : param.drop;
		if (destroyed || next === active) return;
		active = next;
		const ticket = ++revision;
		const wasHidden = node.hidden;
		const current = animation ? node.ownerDocument.defaultView?.getComputedStyle(node) : null;
		const edge = drop?.() ?? 0;
		const away = edge ? edgeFrame(screenShift(edge)) : closedFrame;
		const from = current ? { opacity: current.opacity, transform: current.transform } : wasHidden ? away : openFrame;
		animation?.cancel(); animation = null;
		node.inert = !next;
		node.setAttribute('aria-hidden', String(!next));
		if ((!next && wasHidden) || reducedMotion(node) || typeof node.animate !== 'function') {
			node.hidden = !next;
			return;
		}
		node.hidden = false;
		const running = node.animate([from, next ? openFrame : away], {
			duration: edge ? SCREEN_DROP_MS : next ? SURFACE_ENTER_MS : SURFACE_EXIT_MS,
			easing: SURFACE_EASING, fill: 'both'
		});
		animation = running;
		void running.finished.then(() => {
			if (destroyed || ticket !== revision) return;
			node.hidden = !active;
			animation = null;
			running.cancel();
		}, () => { /* Cancellation is expected when the reader reverses or leaves. */ });
	}
	update(initial);
	return { update, destroy() { destroyed = true; ++revision; animation?.cancel(); animation = null; } };
};
