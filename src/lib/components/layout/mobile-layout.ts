export interface MobileLayoutState {
	/** The new touch layout is on. Off by default. */
	beta: boolean;
}

export const MOBILE_LAYOUT_DEFAULTS: MobileLayoutState = { beta: false };

/** Read a stored blob back into a valid state: anything unrecognised keeps the classic layout. */
export function normalizeMobileLayout(raw: unknown): MobileLayoutState {
	const beta = (raw as Partial<MobileLayoutState> | null)?.beta;
	return { beta: typeof beta === 'boolean' ? beta : MOBILE_LAYOUT_DEFAULTS.beta };
}

/** How far the visible viewport has to shrink below its full height before a keyboard is
 *  taken to be on screen: more than any browser bar can account for, less than any
 *  on-screen keyboard. */
export const KEYBOARD_MIN_HEIGHT = 150;

/** How long a focused composer waits after the on-screen keyboard closes before letting go
 *  of focus. Long enough to ride out the keyboard blinking away (switching keyboards,
 *  dictation, the emoji panel), short enough that the navigation comes back on its own. */
export const KEYBOARD_RELEASE_MS = 2000;

/**
 * Tells when an on-screen keyboard opens and closes from the visible viewport's size alone,
 * since no browser reports the keyboard itself. The full height is the tallest seen at the
 * current width, so turning the device starts over rather than mistaking the new
 * orientation for a keyboard.
 */
export class KeyboardWatch {
	private width = 0;
	private fullHeight = 0;
	open = false;

	/** Feed the visible viewport's size; returns the change it shows, if any. */
	update(width: number, height: number): 'opened' | 'closed' | null {
		if (Math.abs(width - this.width) > 1) {
			this.width = width;
			this.fullHeight = height;
			const was = this.open;
			this.open = false;
			return was ? 'closed' : null;
		}
		this.fullHeight = Math.max(this.fullHeight, height);
		const open = this.fullHeight - height > KEYBOARD_MIN_HEIGHT;
		if (open === this.open) return null;
		this.open = open;
		return open ? 'opened' : 'closed';
	}
}
