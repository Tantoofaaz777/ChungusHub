/**
 * Side Prompts' pure model, shared by persistence, prompt assembly and the UI.
 *
 * A side prompt is a reusable instruction run by hand over a range of turns. What it
 * answers is saved on the chat and printed by `{{side::name}}`. Import-free on purpose:
 * the generation path resolves it against fresh db rows while the token meter resolves
 * the store's cache, and the two must agree.
 */

/** One library entry, app-wide. Results point at `id`, so renaming keeps them. */
export interface SidePrompt {
	id: string;
	name: string;
	prompt: string;
}

/** One saved answer for one chat, anchored on the last turn it read. */
export interface SidePromptResult {
	id: string;
	chatId: string;
	promptId: string;
	content: string;
	anchorId: string;
	/** The response version of the anchor turn that was read; null for turns without versions. */
	anchorVariantId: string | null;
	/** 1-based turn numbers of the range that was read, as shown in the transcript. */
	fromTurn: number;
	toTurn: number;
	createdAt: number;
	updatedAt: number;
}

export type SaveSidePromptResult =
	| { id: string; chatId: string; content: string }
	| {
			chatId: string;
			promptId: string;
			content: string;
			anchorId: string;
			anchorVariantId: string | null;
			fromTurn: number;
			toTurn: number;
	  };

export const SIDE_PROMPT_NAME_MAX = 40;
export const SIDE_PROMPT_CONTENT_MAX = 500_000;
/** Letters (accents included), digits, `_` and `-`: one word, so the command can end the
 *  name at a space and the macro can end it at the closing braces. */
const NAME_PATTERN = /^[\p{L}\p{N}_-]+$/u;

/** The spelling names are compared by. */
export const sidePromptKey = (name: string): string => name.trim().toLowerCase();

/** Why a name cannot be used, or null when it can. */
export function sidePromptNameError(name: string, others: readonly SidePrompt[] = []): string | null {
	const trimmed = name.trim();
	if (!trimmed) return 'Give it a name.';
	if (trimmed.length > SIDE_PROMPT_NAME_MAX) return `Use at most ${SIDE_PROMPT_NAME_MAX} characters.`;
	if (!NAME_PATTERN.test(trimmed)) return 'Use letters, numbers, - or _, without spaces.';
	if (others.some((other) => sidePromptKey(other.name) === sidePromptKey(trimmed))) return 'Another side prompt has this name.';
	return null;
}

export function normalizeSidePrompts(raw: unknown): SidePrompt[] {
	if (!Array.isArray(raw)) return [];
	const out: SidePrompt[] = [];
	for (const value of raw) {
		if (!value || typeof value !== 'object') continue;
		const { id, name, prompt } = value as Record<string, unknown>;
		if (typeof id !== 'string' || !id || typeof name !== 'string' || typeof prompt !== 'string') continue;
		if (sidePromptNameError(name, out) || out.some((other) => other.id === id)) continue;
		out.push({ id, name: name.trim(), prompt });
	}
	return out;
}

/** What `/sideprompt` was given: a name and, optionally, the turns to read. */
export interface SidePromptCall {
	name: string;
	/** 1-based; absent = from the first turn. */
	from?: number;
	/** 1-based; absent = to the newest turn. */
	to?: number;
}

/** `inventory`, `inventory 1-60`, `inventory 20-` or `inventory 12`. Null when the range
 *  cannot be read; an empty argument answers an empty name. */
export function parseSidePromptArg(arg: string): SidePromptCall | null {
	const trimmed = arg.trim();
	if (!trimmed) return { name: '' };
	const match = /^(\S+)(?:\s+(\d+)\s*(?:(-)\s*(\d+)?)?)?$/.exec(trimmed);
	if (!match) return null;
	const [, name, start, dash, end] = match;
	if (start === undefined) return { name };
	const from = Number(start);
	const to = end !== undefined ? Number(end) : dash ? undefined : from;
	return { name, from, ...(to === undefined ? {} : { to }) };
}

/** Clamp a requested range to the turns that exist. Zero counts as the first turn, so
 *  `0-60` (SillyTavern's numbering) reads from the start. Null when nothing is in range. */
export function resolveTurnRange(
	turnCount: number,
	from: number | undefined,
	to: number | undefined
): { from: number; to: number } | null {
	const start = Math.max(1, from ?? 1);
	const end = Math.min(turnCount, to === undefined ? turnCount : Math.max(1, to));
	return start <= end ? { from: start, to: end } : null;
}

export interface SideTurn {
	id: string;
	selectedVariantId?: string;
}

/**
 * The answer in force for each prompt on this path: the newest one whose anchor turn is on
 * it, showing the version that was read. An answer read from another branch or another
 * swipe stays saved and sits out until that turn is back.
 */
export function activeSideResults(
	results: readonly SidePromptResult[],
	path: readonly SideTurn[]
): Map<string, SidePromptResult> {
	const turns = new Map(path.map((turn) => [turn.id, turn]));
	const active = new Map<string, SidePromptResult>();
	for (const result of results) {
		const turn = turns.get(result.anchorId);
		if (!turn) continue;
		if (result.anchorVariantId && turn.selectedVariantId && result.anchorVariantId !== turn.selectedVariantId) continue;
		const current = active.get(result.promptId);
		if (!current || result.createdAt >= current.createdAt) active.set(result.promptId, result);
	}
	return active;
}

/** The `{{side::name}}` values for a path, keyed by {@link sidePromptKey}. */
export function sideMacroValues(
	prompts: readonly SidePrompt[],
	results: readonly SidePromptResult[],
	path: readonly SideTurn[]
): Record<string, string> {
	const active = activeSideResults(results, path);
	const values: Record<string, string> = Object.create(null);
	for (const prompt of prompts) {
		const result = active.get(prompt.id);
		if (result) values[sidePromptKey(prompt.name)] = result.content;
	}
	return values;
}
