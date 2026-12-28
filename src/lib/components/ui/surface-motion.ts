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

/** The touch layout's screens come down from under the top bar and go back up into it. One
 *  replaced by another is pushed out of the bottom by the one coming down, on the same clock
 *  and curve, so the two never overlap. */
export const SCREEN_DROP_MS = 300;
export const SCREEN_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

/** Where a screen drops from or leaves to, as a translateY percentage: -100 is above its
 *  place (under the bar), 100 below it. */
export function screenShift(edge: number): number {
	return edge * 100;
}

/** The dropping variant of surfaceMotion for screens mounted by an {#if}. `drop` is read as
 *  the transition starts: -1 for the top edge, 1 for the bottom one, 0 (a docked panel)
 *  for the plain surface motion. */
export function screenMotion(node: HTMLElement, { drop }: { drop: () => number }):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	const surface = surfaceMotion(node);
	return ({ direction } = { direction: 'in' }) => {
		const edge = drop();
		if (!edge) return surface({ direction });
		const shift = screenShift(edge);
		return {
			duration: reducedMotion(node) ? 0 : SCREEN_DROP_MS,
			// cubicOut is SURFACE_EASING in script, which retained panels move on too.
			easing: cubicOut,
			css: (_t, u) => `transform: translateY(${shift * u}%);`
		};
	};
}

/** A sheet travels its whole height, far more than a screen's short slide, so it is given
 *  longer to do it. */
export const SHEET_ENTER_MS = 320;
export const SHEET_EXIT_MS = 260;

function sheetTiming(node: HTMLElement, direction: 'in' | 'out') {
	return {
		duration: reducedMotion(node) ? 0 : direction === 'out' ? SHEET_EXIT_MS : SHEET_ENTER_MS,
		// Leaving eases in as well: a plain ease-out spends most of the height in its first frames.
		easing: direction === 'out' ? cubicInOut : cubicOut
	};
}

/** A sheet against the bottom edge: its whole height up, and back down the way it came. */
export function sheetMotion(node: HTMLElement):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		...sheetTiming(node, direction),
		css: (_t, u) => `transform: translateY(${100 * u}%);`
	});
}

/** The sheet's backdrop, on the same clock. It hands the scrim a number rather than fading
 *  the portal, which would take the sheet with it and show the chat through it mid-slide. */
export function sheetScrimMotion(node: HTMLElement):
	(options?: { direction: 'in' | 'out' }) => TransitionConfig {
	return ({ direction } = { direction: 'in' }) => ({
		...sheetTiming(node, direction),
		css: (t) => `--sheet-fade: ${t};`
	});
}
