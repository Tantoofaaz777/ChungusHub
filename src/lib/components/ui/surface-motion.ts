import { cubicIn, cubicOut, quintOut } from 'svelte/easing';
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

/** A sheet rises the whole of its own height from the bottom edge and sinks back the same
 *  way, decelerating in and accelerating out, as a sheet does on a phone. It travels from
 *  wherever a drag on its handle left it (`--sheet-drag`), so a sheet let go of halfway
 *  down sinks on from there instead of jumping back up first. */
export const SHEET_ENTER_MS = 340;
export const SHEET_EXIT_MS = 220;
export function sheetMotion(node: HTMLElement): (options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		duration: reducedMotion(node) ? 0 : direction === 'out' ? SHEET_EXIT_MS : SHEET_ENTER_MS,
		easing: direction === 'out' ? cubicIn : quintOut,
		css: (_t, u) => `transform: translateY(calc(var(--sheet-drag, 0px) + ${u * 100}%));`
	});
}

/** The portal behind a sheet. It fades for exactly as long as the sheet travels: the sheet
 *  is its child, so a portal faded out first would take the sheet with it mid-slide. */
export function sheetScrimMotion(node: HTMLElement): (options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		duration: reducedMotion(node) ? 0 : direction === 'out' ? SHEET_EXIT_MS : SURFACE_ENTER_MS,
		easing: cubicOut,
		css: (t) => `opacity: ${t};`
	});
}
