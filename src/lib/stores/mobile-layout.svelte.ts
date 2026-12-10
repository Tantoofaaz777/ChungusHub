/**
 * Opt-in switch for the new touch layout: the floating navigation pill, the chat
 * header with its ⋮ menu, and the one-row composer. It is built in steps behind this
 * flag so the current layout keeps working while the new one is refined; once the new
 * layout is the default, the flag and the classic layout go together.
 *
 * Saved on this device only, like the desktop layout preferences: turning the beta on
 * on a phone leaves every other device on the layout it already has.
 */

import { MOBILE_LAYOUT_DEFAULTS, normalizeMobileLayout, type MobileLayoutState } from '#lib/components/layout/mobile-layout.ts';

const STORAGE_KEY = 'chungushub-mobile-layout';

class MobileLayoutStore {
	beta = $state(MOBILE_LAYOUT_DEFAULTS.beta);
	/** The composer holds focus: someone is writing, so the navigation pill steps aside.
	 *  Runtime only, set by InputArea while the beta is on. */
	composing = $state(false);

	constructor() {
		if (typeof window === 'undefined') return;
		try {
			this.beta = normalizeMobileLayout(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')).beta;
		} catch { /* Private browsing or invalid storage keeps the classic layout. */ }
	}

	setBeta(beta: boolean) {
		this.beta = beta;
		try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ beta } satisfies MobileLayoutState)); }
		catch { /* The switch still applies for this session when storage is unavailable. */ }
	}
}

export const mobileLayoutStore = new MobileLayoutStore();
