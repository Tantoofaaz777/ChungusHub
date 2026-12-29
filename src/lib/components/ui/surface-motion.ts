import { cubicOut } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';

export const SURFACE_ENTER_MS = 200;
export const SURFACE_EXIT_MS = 140;
export const SURFACE_OFFSET = 8;
export const SURFACE_EASING = 'cubic-bezier(0.215, 0.61, 0.355, 1)';

export function reducedMotion(node: HTMLElement): boolean {
	return !!node.closest('[data-motion="reduced"]') ||
		!!node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Geometry stays fixed; only the painted surface moves. Deferred options support reversal. */
export function surfaceMotion(node: HTMLElement, { offset = SURFACE_OFFSET, fade = true } = {}):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	const style = node.ownerDocument.defaultView?.getComputedStyle(node);
	const transform = style?.transform && style.transform !== 'none' ? style.transform : '';
	const opacity = Number.parseFloat(style?.opacity ?? '1');
	return ({ direction } = { direction: 'in' }) => ({
		duration: reducedMotion(node) ? 0 : direction === 'out' ? SURFACE_EXIT_MS : SURFACE_ENTER_MS,
		easing: cubicOut,
		css: (t, u) => `${fade ? `opacity: ${opacity * t};` : ''}${offset ? `transform: ${transform} translateY(${offset * u}px);` : ''}`
	});
}

/** A portal containing fixed children must never acquire a transform. */
export function scrimMotion(node: HTMLElement) {
	return surfaceMotion(node, { offset: 0 });
}

/** The curve of the touch layout's slides between the levels of a popup. */
export const SCREEN_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

/** A view that slides in as another replaces it, on the desktop's Library shelves. */
export const VIEW_SLIDE_MS = 300;

/** The touch layout's screens only fade, briefly enough that nobody waits on one. */
export const SCREEN_IN_MS = 180;
export const SCREEN_OUT_MS = 140;

/** How a screen is moving, read as its motion starts: `docked` sits beside the chat and takes
 *  the plain surface motion; `replaced` is making way for another screen and goes at once, so
 *  the two never read through each other; `shown` is a touch screen arriving or closing. */
export type ScreenMove = 'docked' | 'shown' | 'replaced';

export function screenMs(move: 'shown' | 'replaced', entering: boolean): number {
	if (move === 'replaced') return 0;
	return entering ? SCREEN_IN_MS : SCREEN_OUT_MS;
}

/** The fading variant of surfaceMotion for screens mounted by an {#if}. */
export function screenMotion(node: HTMLElement, { move }: { move: () => ScreenMove }):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	const surface = surfaceMotion(node);
	return ({ direction } = { direction: 'in' }) => {
		const how = move();
		if (how === 'docked') return surface({ direction });
		return {
			duration: reducedMotion(node) ? 0 : screenMs(how, direction === 'in'),
			easing: cubicOut,
			css: (t) => `opacity: ${t};`
		};
	};
}
