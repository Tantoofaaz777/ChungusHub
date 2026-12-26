import { cubicOut, cubicInOut } from 'svelte/easing';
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

/** The touch layout's screens (Library, Preset, Settings) slide sideways as they fade, along
 *  the order of the navigation bar: a screen to the right of the one you left comes in from
 *  the right, and goes back out the same way. A short travel, so the fade does the rest. */
export const SCREEN_SLIDE = 20; // percent of the screen's own width
export const SCREEN_ENTER_MS = 210;
export const SCREEN_EXIT_MS = 160;
export const SCREEN_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

/** Where a screen slides from or to, as a translateX percentage. `dir` is the step along
 *  the bar (+1 toward the right, -1 toward the left): an arriving screen comes from that
 *  side, a leaving one heads for the other. */
export function screenShift(dir: number, direction: 'in' | 'out'): number {
	return (direction === 'in' ? dir : -dir) * SCREEN_SLIDE;
}

/** The sideways variant of surfaceMotion for screens mounted by an {#if}. `slide` is read as
 *  the transition starts; 0 (no step along the bar) falls back to the plain surface motion. */
export function screenMotion(node: HTMLElement, { slide }: { slide: () => number }):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	const surface = surfaceMotion(node);
	return ({ direction } = { direction: 'in' }) => {
		const dir = slide();
		if (!dir) return surface({ direction });
		const shift = screenShift(dir, direction);
		return {
			duration: reducedMotion(node) ? 0 : direction === 'out' ? SCREEN_EXIT_MS : SCREEN_ENTER_MS,
			easing: cubicOut,
			css: (t, u) => `opacity: ${t}; transform: translateX(${shift * u}%);`
		};
	};
}

/** A drawer travels its whole width, far more than a screen's short slide, so it is given
 *  longer to do it. */
export const DRAWER_ENTER_MS = 320;
export const DRAWER_EXIT_MS = 260;

function drawerTiming(node: HTMLElement, direction: 'in' | 'out') {
	return {
		duration: reducedMotion(node) ? 0 : direction === 'out' ? DRAWER_EXIT_MS : DRAWER_ENTER_MS,
		// Leaving eases in as well: a plain ease-out spends most of the width in its first frames.
		easing: direction === 'out' ? cubicInOut : cubicOut
	};
}

/** A drawer docked to the left edge: its whole width in, and back out the way it came. */
export function drawerMotion(node: HTMLElement):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		...drawerTiming(node, direction),
		css: (_t, u) => `transform: translateX(${-100 * u}%);`
	});
}

/** The drawer's backdrop, on the same clock. It hands the scrim a number rather than fading
 *  the portal, which would take the drawer with it and show the chat through it mid-slide. */
export function drawerScrimMotion(node: HTMLElement):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		...drawerTiming(node, direction),
		css: (t) => `--drawer-fade: ${t};`
	});
}
