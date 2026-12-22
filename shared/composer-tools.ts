/** The touch composer's tools after Home, in the order they ship in. */
export const COMPOSER_TOOL_IDS = ['sidePrompts', 'presetControls', 'notes', 'steering', 'impersonate', 'spellcheck'] as const;

export type ComposerToolId = (typeof COMPOSER_TOOL_IDS)[number];

/** A saved order made whole: unknown and repeated entries dropped, and any tool it does not
 *  name (one added since it was saved) put at the end. */
export function normalizeComposerOrder(raw: unknown): ComposerToolId[] {
	const saved = Array.isArray(raw) ? raw.filter((id): id is ComposerToolId => COMPOSER_TOOL_IDS.includes(id)) : [];
	return [...new Set([...saved, ...COMPOSER_TOOL_IDS])];
}

/** Put the tools on screen in their new order. The hidden ones (an engine switched off)
 *  keep the places they had, so they come back where the reader left them. */
export function reorderVisible(order: readonly ComposerToolId[], visible: readonly ComposerToolId[]): ComposerToolId[] {
	const moved = new Set(visible);
	let next = 0;
	return order.map((id) => (moved.has(id) ? visible[next++] : id));
}
