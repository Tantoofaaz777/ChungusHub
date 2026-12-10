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
