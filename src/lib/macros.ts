/**
 * The one macro module: registry and engine in a single file, so a macro is declared,
 * documented and substituted in exactly one place.
 *  - MACROS is the one list of what every macro means and where it resolves.
 *  - `substitute()` is the one string-substitution primitive every surface shares.
 *  - `expandMacros()` is the context-aware preset engine; it resolves its macro NAMES from
 *    MACROS too (see SYSTEM_MACROS) and defers the actual substitution to `substitute()`.
 *
 * Macros are GLOBAL: every macro-resolving surface (presets, the opening scene, the
 * composer transforms, memory templates) resolves the shared engine macros from the same
 * MacroContext, and each flow layers its own values on top (draft text, memory batches, …).
 * A macro whose data doesn't exist where it's used stays literal, visible in the prompt and
 * never silently gated. Flow values always win on a name collision.
 */

import type {
	CharacterTraits,
	PermanentTraitDef,
	PersonaForms,
	TraitKey
} from '#lib/types/library.ts';
import { PERMANENT_TRAITS } from '#lib/types/library.ts';
import type { Message } from '#lib/types/chat.ts';
import type { PromptControl } from '#lib/types/database.ts';
import type { LorebookPlacedGroup, LorebookTrace } from '#lib/lorebook/types.ts';
import { normalizeLorebookOutletName } from '#lib/lorebook/types.ts';
import { formatControlForPrompt } from '#lib/utils/prompt-controls.ts';
import { applyIfBlocks, toggleStates, type ToggleState } from '#lib/utils/if-blocks.ts';
import { personaPronouns } from '#lib/utils/persona-pronouns.ts';
import { expandCardCbs, resolveCardCbs, type CardTextMode } from '#lib/card-cbs.ts';
import { stripMacroComments } from '#shared/macro-comments.ts';
import { resolveAuthorsNote, type CharacterAuthorsNote } from '../../shared/character-authors-note';

// ============================================================================
// Registry: definitions + the shared substitution primitive
// ============================================================================

/** Display buckets for the macro reference, in the order the reference panel shows them. */
export type MacroGroup = 'names' | 'persona-pronoun' | 'context' | 'time' | 'character-field' | 'memory';

/** Ordered group metadata for the macro reference UIs. */
export const MACRO_GROUPS: readonly { id: MacroGroup; label: string; hint: string }[] = [
	{ id: 'names', label: 'Names', hint: 'inline name references' },
	{ id: 'persona-pronoun', label: 'Persona pronouns', hint: "the active protagonist's grammatical forms" },
	{ id: 'context', label: 'Story & context', hint: 'profiles, world info, history, memory' },
	{ id: 'time', label: 'Date & time', hint: "the reader's own clock, read as the prompt is built" },
	{ id: 'character-field', label: 'Character fields', hint: 'one card field at a time' },
	{ id: 'memory', label: 'Memory pipeline', hint: 'filled while the memory engine runs, literal anywhere else' }
];

export interface MacroDef {
	/** The macro name without braces, e.g. 'lastCharMessage'. */
	name: string;
	/** One-line description shown in the macro-reference UIs. */
	description: string;
	/**
	 * Structural macros inject native-role messages instead of inline text (the preset
	 * engine handles them specially). They can't be filled by a plain string substitution.
	 */
	structural?: boolean;
	/** Display bucket for the macro reference. */
	group: MacroGroup;
	/**
	 * Engine macros resolve from the shared MacroContext (story + chat state) on EVERY
	 * surface. The rest are flow macros: their value only exists while a specific flow
	 * runs (a memory pass) and is supplied by that flow.
	 */
	engine?: boolean;
	/**
	 * The registered name describes a shape, such as {{chatHistoryLastN}} or {{outlet::name}}.
	 * A dedicated parser reads its number or argument; it is not an exact SYSTEM_MACROS key.
	 */
	parameterized?: boolean;
	/** A usable example name for reference UIs to display and copy (without braces). */
	example?: string;
}

/**
 * Every macro the app knows about. The one place to add/rename/document a macro.
 *
 * Names follow SillyTavern's wherever ST has a macro for the same thing, so a preset author
 * coming from ST writes what their fingers already know. The ones ST has no equivalent for
 * ({{character}}, {{lorebook}}, {{chatHistory}}, {{memory}}, the memory-flow set) keep the
 * same camelCase shape so the registry reads as one system rather than two conventions.
 */
export const MACROS: readonly MacroDef[] = [
	{ name: 'random:values', example: 'random:one,two,three', description: 'Choose an item from a comma-separated list; escape commas with a backslash.', engine: true, parameterized: true, group: 'context' },
	{ name: 'pick:values', example: 'pick:one,two,three', description: 'Choose a stable item from a comma-separated list.', engine: true, parameterized: true, group: 'context' },
	{ name: 'roll:N', example: 'roll:d6', description: 'Roll a die with N sides, for example {{roll:d6}}.', engine: true, parameterized: true, group: 'context' },
	{ name: 'reverse:text', description: 'Reverse the supplied text.', engine: true, parameterized: true, group: 'context' },
	{ name: '// text', description: 'A hidden comment, excluded from prompts and lorebook scans.', engine: true, parameterized: true, group: 'context' },
	{ name: 'hidden_key:text', description: 'A hidden keyword available only to recursive lorebook scans.', engine: true, parameterized: true, group: 'context' },
	{ name: 'comment:text', description: 'An inline comment shown in the story but excluded from prompts and scans.', engine: true, parameterized: true, group: 'context' },
	// ----- Engine-owned (resolved from real story + chat state, everywhere) -----
	{ name: 'model', description: 'The model this request is sent to, as its connection names it.', engine: true, group: 'names' },
	{ name: 'user', description: 'Persona / protagonist name.', engine: true, group: 'names' },
	{ name: 'userLower', description: 'Persona / protagonist name in lowercase.', engine: true, group: 'names' },
	{ name: 'surname', description: 'Persona surname, as set in the persona editor.', engine: true, group: 'names' },
	{ name: 'char', description: 'Character name (resolved per-character inside their own fields).', engine: true, group: 'names' },
	{ name: 'charLower', description: 'Character name in lowercase (resolved per-character inside their own fields).', engine: true, group: 'names' },
	{ name: 'sub', description: 'Persona subjective pronoun, such as she.', engine: true, group: 'persona-pronoun' },
	{ name: 'obj', description: 'Persona objective pronoun, such as her.', engine: true, group: 'persona-pronoun' },
	{ name: 'poss', description: 'Persona possessive determiner, such as her in “her book”.', engine: true, group: 'persona-pronoun' },
	{ name: 'ref', description: 'Persona reflexive pronoun, such as herself.', engine: true, group: 'persona-pronoun' },
	{ name: 'poss_p', description: 'Persona possessive pronoun, such as hers.', engine: true, group: 'persona-pronoun' },
	{ name: 'persona', description: "The active persona's description.", engine: true, group: 'context' },
	{ name: 'character', description: "The active character's full profile (the whole-sheet blob).", engine: true, group: 'context' },
	{ name: 'lorebook', description: 'Lorebook entries, keyword-matched against recent messages.', engine: true, group: 'context' },
	{ name: 'outlet::name', description: 'Activated lorebook entries assigned to this outlet. Empty when none are active.', engine: true, parameterized: true, group: 'context' },
	{ name: 'side::name', example: 'side::inventory', description: "The saved answer of the side prompt with that name, for this chat. Empty until it has run here.", engine: true, parameterized: true, group: 'context' },
	{ name: 'memory', description: 'Legacy placeholder. Manual memories replace their source messages directly; no recall block is generated.', group: 'context' },
	{ name: 'authorsNote', description: "This chat's author's notes combined with its character's enabled private note. Place in a preset or lorebook entry.", engine: true, group: 'context' },
	{ name: 'chatHistory', description: 'Every turn, as native-role messages. Prompt items only: anywhere else it resolves to nothing.', engine: true, structural: true, group: 'context' },
	{ name: 'chatHistoryLastN', example: 'chatHistoryLast20', description: 'Only the newest N turns, as a plain transcript. Write the number: {{chatHistoryLast20}}.', engine: true, parameterized: true, group: 'context' },
	{ name: 'lastMessage', description: 'The newest turn, as inline text. A copy: the turn itself still rides {{chatHistory}}.', engine: true, group: 'context' },
	{ name: 'lastUserMessage', description: 'The newest user turn, as inline text.', engine: true, group: 'context' },
	{ name: 'lastCharMessage', description: 'The newest character turn, as inline text.', engine: true, group: 'context' },

	{ name: 'time', description: 'Current local time, e.g. 6:02 PM.', engine: true, group: 'time' },
	{ name: 'date', description: 'Current local date, e.g. August 22, 2026.', engine: true, group: 'time' },
	{ name: 'weekday', description: 'Current day of the week, e.g. Saturday.', engine: true, group: 'time' },
	{ name: 'isotime', description: 'Current local time as 24-hour HH:MM.', engine: true, group: 'time' },
	{ name: 'isodate', description: 'Current local date as YYYY-MM-DD.', engine: true, group: 'time' },

	// ----- Per-field character macros (place one card field individually) -----
	{ name: 'description', description: "The character's description field, on its own.", engine: true, group: 'character-field' },
	{ name: 'personality', description: "The character's personality-summary field, on its own.", engine: true, group: 'character-field' },
	{ name: 'charFirstMessage', description: "The character's opening message field, on its own.", engine: true, group: 'character-field' },
	{ name: 'mesExamples', description: "The character's example dialogue, block-formatted: <START> markers become the preset's example separator.", engine: true, group: 'character-field' },
	{ name: 'mesExamplesRaw', description: "The character's example dialogue exactly as the card wrote it, unformatted.", engine: true, group: 'character-field' },
	{ name: 'charPrompt', description: "The character card's own system-prompt override.", engine: true, group: 'character-field' },
	{ name: 'charInstruction', description: "The card's post-history instructions (jailbreak).", engine: true, group: 'character-field' },
	{ name: 'charVersion', description: "The character card's version tag.", engine: true, group: 'character-field' },
	{ name: 'charCreatorNotes', description: "The card's creator notes.", engine: true, group: 'character-field' },
	// SillyTavern names the notes macro but has none for the credit beside it, so this one
	// stays in the same char* family rather than inventing a second shape for one field.
	{ name: 'charCreator', description: "Who made the card (its Created by field).", engine: true, group: 'character-field' },
	// Belongs to the character card, and only to it. The opening-scene engine carries
	// its own typed direction in the call-site key {{idea}} precisely so it never
	// shadows this one (see generateOpeningScene in stores/messages.svelte.ts).
	{ name: 'scenario', description: "The character's scenario field.", engine: true, group: 'character-field' },

	// ----- Memory pipeline flow (extraction / promotion) -----
	{ name: 'deepMemory', description: 'Older, already-compacted arcs.', group: 'memory' },
	{ name: 'recentEpisodes', description: 'The newest raw episode summaries.', group: 'memory' },
	{ name: 'batch', description: "The new scene's messages to digest.", group: 'memory' },
	{ name: 'sceneLength', description: 'How long the episode should be, scaled to the batch.', group: 'memory' },
	{ name: 'mergeMode', description: 'Guidance on whether the merge continues a layer or starts fresh.', group: 'memory' },
	{ name: 'higherContext', description: 'Already-compacted context that must not be restated.', group: 'memory' },
	{ name: 'episodes', description: 'The episode summaries being merged.', group: 'memory' },
	{ name: 'recent', description: 'Recent episode summaries included in recall.', group: 'memory' }
] as const;

/** Names of the engine-owned macros that resolve exactly as written, derived so it can never
 *  drift from MACROS. Parameterized spellings use their dedicated parsers instead. */
export const SYSTEM_MACROS: readonly string[] = MACROS.filter((m) => m.engine && !m.parameterized).map(
	(m) => m.name
);

/** Names of the structural macros, derived so it can never drift from MACROS. Every site
 *  that has to recognise them (the assembly tag scan, the nested-expansion fallback below)
 *  reads this list rather than spelling the names out again. */
export const STRUCTURAL_MACROS: readonly string[] = MACROS.filter((m) => m.structural).map(
	(m) => m.name
);

/** Matches flat names, dotted names and colon arguments outside slash comments. */
const MACRO_REGEX = /\{\{\s*(\w+(?:\.\w+)?(?::[^{}]*?)?)\s*\}\}/g;
const LEGACY_CHARACTER_REF = /<(?:char|bot)>/gi;

/** Each match keeps its offsets in the authored template. */
export function matchMacros(text: string) {
	return stripMacroComments(text, 'mask').matchAll(MACRO_REGEX);
}

/** Heads each example-dialogue block when the preset names no `exampleSeparator` of its own
 *  (SillyTavern's <START> marker becomes this). An empty separator is a real choice, meaning
 *  no header line at all, so this is only ever the fallback for an ABSENT one. */
export const DEFAULT_EXAMPLE_SEPARATOR = '***';

/**
 * The one substitution primitive. Replaces every {{key}} from `values` in a single pass, so
 * a value containing {{...}} is never re-scanned, and through a function replacement so
 * literal $-sequences in a value aren't treated as replacement patterns.
 * Macros with no entry in `values` are left literal (so typos surface instead of vanishing).
 */
export function substitute(template: string, values: Record<string, string>, mode: CardTextMode = 'prompt'): string {
	if (!template) return '';
	const visible = stripMacroComments(template);
	return visible.replace(MACRO_REGEX, (match, name: string) => {
		if (Object.hasOwn(values, name)) return values[name];
		const canonical = SYSTEM_MACROS.find((key) => key.toLowerCase() === name.toLowerCase());
		if (canonical && Object.hasOwn(values, canonical)) return values[canonical];
		return resolveCardCbs(name, { mode, seed: visible }) ?? match;
	});
}

export function isBuiltinMacro(name: string): boolean {
	return SYSTEM_MACROS.some((key) => key.toLowerCase() === name.toLowerCase()) ||
		outletMacroName(name) !== undefined || sidePromptMacroName(name) !== undefined ||
		cappedHistoryTurns(name) !== undefined || resolveCardCbs(name, { rng: () => 0 }) !== undefined;
}

/** Undefined for other macros; an empty outlet is recognized but resolves to nothing. */
export function outletMacroName(macro: string): string | undefined {
	const match = /^outlet::([\s\S]*)$/i.exec(macro);
	return match ? normalizeLorebookOutletName(match[1]) : undefined;
}

/** The side prompt a `{{side::name}}` macro names, folded for lookup; undefined for other macros. */
export function sidePromptMacroName(macro: string): string | undefined {
	const match = /^side::([\s\S]*)$/i.exec(macro);
	return match ? match[1].trim().toLowerCase() : undefined;
}

/** Only explicit references in the request's templates enable an outlet destination. */
export function referencedLorebookOutlets(templates: Iterable<string>): Set<string> {
	const names = new Set<string>();
	for (const template of templates) {
		for (const macro of extractMacroNames(template)) {
			const name = outletMacroName(macro);
			if (name) names.add(name);
		}
	}
	return names;
}

/** Parses a {{chatHistoryLastN}} macro name into N, or undefined for any other name.
 *  The one place the parameterized shape is defined. */
export function cappedHistoryTurns(name: string): number | undefined {
	const match = name.match(/^chatHistoryLast(\d+)$/i);
	return match ? Number(match[1]) : undefined;
}

/** Plain-text transcript, "Name: content" per turn: the inline-text form of chat history.
 *  `lastN` keeps only the newest N turns; omitted means ALL turns. Backs
 *  {{chatHistoryLastN}} so the format can't drift. */
function renderTranscript(
	messages: Message[],
	user: string,
	char: string,
	lastN?: number,
	userPronouns?: PersonaForms
): string {
	const turns = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
	const kept = lastN === undefined ? turns : lastN > 0 ? turns.slice(-lastN) : [];
	return kept
		.map(
			(m) =>
				`${m.role === 'user' ? user : char}: ${expandSelfRefs(m.content, char, user, userPronouns)}`
		)
		.join('\n\n');
}

/** The unique macro names referenced in a piece of text (without braces). */
export function extractMacroNames(text: string): string[] {
	if (!text) return [];
	const names = new Set<string>();
	for (const match of stripMacroComments(text).matchAll(MACRO_REGEX)) {
		names.add(match[1]);
	}
	return [...names];
}

/** Match substitution's whitespace and built-in case folding; flow/control keys stay exact. */
export function referencesMacro(text: string, name: string): boolean {
	const foldCase = SYSTEM_MACROS.includes(name);
	return extractMacroNames(text).some((candidate) => candidate === name || (foldCase && candidate.toLowerCase() === name.toLowerCase()));
}

// ============================================================================
// Tag-block pruning: remove macro blocks only when their resolved content is empty
// ============================================================================
//
// A preset item can wrap a macro in a plain XML tag block (`<memory>{{memory}}</memory>`).
// After pruning children and substituting known values, a block is dropped only if its
// content is nothing but whitespace. Authored text always keeps its block alive, even
// when every macro is empty: it may carry independent rules, not just a framing label.
// Pruning runs bottom-up so an outer wrapper follows its emptied children out.
// Blocks with no macros anywhere are static text and are never touched. Unknown macro
// names stay literal (per `substitute`), keeping their blocks alive so typos stay visible.
// Only plain `<name>` tags (no attributes, no self-closing) form blocks; anything else,
// including unmatched tags, is left alone. Pruning runs on the item TEMPLATE before
// substitution, so tags arriving inside macro values can never form prunable blocks.

/** Plain opening tag, the only shape that forms a prunable block. */
const TAG_OPEN_RE_SRC = '<([A-Za-z][A-Za-z0-9_-]*)>';

interface PruneLevel {
	/** This level's text with pruned child blocks removed (template form, unsubstituted). */
	out: string;
	/** True when this level or anything below references a macro or pruned a block. */
	dynamic: boolean;
}

/** Index right after the close tag matching an open `<name>` whose content starts at `from`,
 *  or -1 when unbalanced. Depth-counted so same-name nesting pairs correctly. */
function findMatchingClose(text: string, name: string, from: number): number {
	const token = new RegExp(`</?${name}>`, 'g');
	token.lastIndex = from;
	let depth = 1;
	let m: RegExpExecArray | null;
	while ((m = token.exec(text)) !== null) {
		depth += m[0][1] === '/' ? -1 : 1;
		if (depth === 0) return m.index;
	}
	return -1;
}

function shouldPrune(block: PruneLevel, values: Record<string, string>): boolean {
	// Check the entire surviving content, including static text. Unknown macros stay
	// literal in `substitute`, so a typo also keeps the block non-empty and visible.
	return block.dynamic && !substitute(block.out, values).trim();
}

/** One nesting level: recurse into child blocks, drop the ones that prune, and report
 *  what this level saw so the caller can judge the enclosing block. */
function pruneLevel(text: string, masked: string, values: Record<string, string>): PruneLevel {
	// Local regex instance: recursion would corrupt a shared one's lastIndex.
	const openRe = new RegExp(TAG_OPEN_RE_SRC, 'g');
	let out = '';
	let ownText = '';
	let dynamic = false;
	let pos = 0;

	let match: RegExpExecArray | null;
	while ((match = openRe.exec(masked)) !== null) {
		const name = match[1];
		const innerStart = match.index + match[0].length;
		const closeAt = findMatchingClose(masked, name, innerStart);
		if (closeAt === -1) continue; // unmatched tag: plain text, keep scanning after it

		const before = text.slice(pos, match.index);
		out += before;
		ownText += before;

		const child = pruneLevel(text.slice(innerStart, closeAt), masked.slice(innerStart, closeAt), values);
		if (shouldPrune(child, values)) {
			dynamic = true; // a pruned child alone can empty this block out
		} else {
			out += `<${name}>${child.out}</${name}>`;
			dynamic = dynamic || child.dynamic;
		}
		pos = closeAt + name.length + 3; // past `</name>`
		openRe.lastIndex = pos;
	}
	const rest = text.slice(pos);
	out += rest;
	ownText += rest;

	return { out, dynamic: dynamic || stripMacroComments(ownText) !== ownText || extractMacroNames(ownText).length > 0 };
}

/**
 * Remove macro-containing tag blocks whose entire resolved content is empty. Returns the
 * template ready for `substitute`: untouched when nothing prunes, whitespace-tidied
 * (gaps collapsed, ends trimmed) when something did.
 */
export function pruneEmptyTagBlocks(text: string, values: Record<string, string>): string {
	if (!text || !text.includes('<')) return text;
	const { out } = pruneLevel(text, stripMacroComments(text, 'mask'), values);
	if (out === text) return text;
	return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ============================================================================
// Engine: context-aware preset expansion
// ============================================================================

export interface MacroContext {
	/** Set while filling macros found in a card field, which is not done a second layer down. */
	insideCardField?: boolean;
	/** The model of the connection this request rides, printed by {{model}}. */
	model?: string;
	/** Composed author's notes, returned in a single substitution pass. */
	authorsNote?: string;
	resolvedPersona?: PromptCharacter | null;
	resolvedCharacters?: PromptCharacter[];
	/** The lorebook block injected at {{lorebook}}, already scanned and rendered by the context
	 *  builder (`resolveLorebooks`, lorebook/engine.ts). Empty when nothing fired. */
	lorebook?: string;
	/** Side prompt answers in force on this path, keyed by folded prompt name. */
	sidePrompts?: Readonly<Record<string, string>>;
	/** Named, activated lore. Only explicit outlet macros insert these strings. */
	lorebookOutlets?: Readonly<Record<string, string>>;
	/** Why that block holds what it holds. A resolution OUTPUT carried here so assembly can hand
	 *  it to the caller that stores it on the turn; no macro reads it. */
	lorebookTrace?: LorebookTrace;
	/** The lore that asked to sit at a depth inside the chat rather than in the block. Another
	 *  resolution OUTPUT, spliced by assembly the way steering is; no macro reads it either. */
	lorebookPlaced?: LorebookPlacedGroup[];
	/** A second render of the same scan, used only if optional V3 lore must yield space. */
	withoutOptionalLore?: () => MacroContext;
	cardLorePositions?: string[];
	chatMessages?: Message[]; // Full chat path for the history and last-turn macros
	/** Names used by standalone engines when the chat has no card or persona. */
	fallbackNames?: { char: string; user: string };
	/** Pre-rendered chat-memory recall block, injected via {{memory}} (empty when off). */
	memory?: string;
	/** Ids of messages folded into memory, excluded from {{chatHistory}} so they're not duplicated. */
	archivedMessageIds?: Set<string>;
	/** Ids of the oldest turns dropped by the context-size budget, excluded from {{chatHistory}}. */
	droppedMessageIds?: Set<string>;
	/** Whether the enabled preset injects {{chatHistory}}: the budget trim can only drop
	 *  turns that something actually renders. Absent = it doesn't, the empty-preset
	 *  fallback's answer. */
	injectsHistory?: boolean;
	/** Active preset's custom controls, binding macro names to user-facing widgets. */
	controls?: PromptControl[];
	/** What `{{if}}` blocks test. Absent = read from `controls` and `customFields`. */
	toggles?: ToggleState;
	/** Global values for the custom controls, keyed by control macro name. */
	customFields?: Record<string, unknown>;
	/** The active preset's opt-in for tag-block pruning (PromptPreset.pruneEmptyBlocks). */
	pruneEmptyBlocks?: boolean;
	/** Per-preset separator that replaces <START> in example dialogue; absent =
	 *  {@link DEFAULT_EXAMPLE_SEPARATOR}. */
	exampleSeparator?: string;
	/** Budget-trim signal: drop this many oldest example-dialogue blocks. */
	droppedExampleBlocks?: number;
}

/**
 * The clock macros, replicating SillyTavern's so a preset written there reads the same here.
 * ST formats each through moment and reads the clock AT SUBSTITUTION TIME, which is what
 * these do:
 *
 *   {{time}}     moment().format('LT')           6:02 PM
 *   {{date}}     moment().format('LL')           August 22, 2026
 *   {{weekday}}  moment().format('dddd')         Saturday
 *   {{isotime}}  moment().format('HH:mm')        18:02
 *   {{isodate}}  moment().format('YYYY-MM-DD')   2026-08-22
 *
 * The locale is pinned to en-US rather than following the browser's, which is the one place
 * this deliberately does NOT do the locally-correct thing. ST never calls `moment.locale`, so
 * it runs on moment's default `en` and a preset saying "the current real time is {{time}},
 * {{weekday}} {{date}}" was written against that shape. A reader on en-GB would otherwise
 * silently get "6:02 pm, Saturday 22 August 2026", changing what the model reads because of
 * where the reader lives.
 *
 * The TIME ZONE is the reader's own: `Date`'s accessors are local, so this is the clock on
 * their wall written in a fixed format, not a fixed clock.
 */
function formatClock(): string {
	return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function formatLongDate(): string {
	return new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function formatWeekday(): string {
	return new Date().toLocaleDateString('en-US', { weekday: 'long' });
}

function pad(n: number): string {
	return String(n).padStart(2, '0');
}

function formatIsoTime(): string {
	const d = new Date();
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatIsoDate(): string {
	const d = new Date();
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface PromptCharacter {
	name: string;
	traits: CharacterTraits;
	greetings?: string[];
	userIconName?: string;
	/** Present for personas; absent data resolves through the neutral pronoun defaults. */
	pronouns?: PersonaForms;
	storyNotes?: string;
}

/** Context-dependent V3 conditions share the same inputs in generation and previews. */
export function cardLoreContext(context: MacroContext) {
	const messages = context.chatMessages ?? [];
	const greetings = context.resolvedCharacters?.[0]?.greetings;
	const index = greetings?.findIndex((greeting) => greeting.trim() === messages[0]?.content.trim());
	return {
		positions: context.cardLorePositions,
		assistantCount: messages.filter((message) => message.role === 'assistant').length,
		greetingIndex: index !== undefined && index >= 0 ? index : undefined,
		userIconName: context.resolvedPersona?.userIconName
	};
}

export function cardLorePositions(items: { enabled: boolean; content: string }[]): string[] {
	const content = items.filter((item) => item.enabled).map((item) => item.content).join('\n');
	const has = (name: string) => new RegExp(`\\{\\{\\s*(?:character|${name})\\s*\\}\\}`, 'i').test(content);
	return [...(has('description') ? ['before_desc', 'after_desc'] : []),
		...(has('personality') ? ['personality'] : []), ...(has('scenario') ? ['scenario'] : [])];
}

export function withLorebookFields(context: MacroContext, fields?: Partial<Record<'before_desc' | 'after_desc' | 'personality' | 'scenario', string>>): MacroContext {
	if (!fields || !context.resolvedCharacters?.length) return context;
	const [character, ...others] = context.resolvedCharacters;
	const traits = { ...character.traits };
	traits.description = [fields.before_desc, traits.description, fields.after_desc].filter(Boolean).join('\n\n');
	for (const key of ['personality', 'scenario'] as const) {
		if (fields[key]) traits[key] = [traits[key], fields[key]].filter(Boolean).join('\n\n');
	}
	return { ...context, resolvedCharacters: [{ ...character, traits }, ...others] };
}

/**
 * Macros this module resolves itself instead of through the plain field map. `mesExamples`
 * lives in PERMANENT_TRAITS like any other field, but its value is block-formatted first
 * (SillyTavern `<START>` handling in `formatExampleDialogue`), so a plain map entry would
 * hand back the raw text and double-resolve it. `{{mesExamplesRaw}}` is the unformatted form
 * of the same field, resolved below: no trait of its own, so it never enters the map.
 */
const SPECIAL_FIELD_MACROS: readonly string[] = ['mesExamples'];

/**
 * Per-field character macros → the trait they resolve. A preset can place any card field on
 * its own with these (SillyTavern-style), independent of the whole-sheet {{character}} blob.
 * They resolve against the chat's bound character; {{persona}} covers the protagonist.
 *
 * Derived from PERMANENT_TRAITS: the trait definitions already pair each field with its
 * macro, so a field that gains, loses, or renames a macro reaches resolution with no second
 * edit here.
 */
const CHARACTER_FIELD_MACROS: Record<string, TraitKey> = Object.fromEntries(
	PERMANENT_TRAITS.character
		.filter((t): t is PermanentTraitDef & { macro: string } => !!t.macro)
		.filter((t) => !SPECIAL_FIELD_MACROS.includes(t.macro))
		.map((t) => [t.macro, t.key])
);

/**
 * Resolve the engine values for every macro a text references: the global half of any
 * substitution. Flow surfaces merge their own values OVER this record (flow wins on a
 * collision), then call `substitute` once, so injected values are never re-scanned.
 * Unknown macros get no entry and stay literal, so typos surface instead of vanishing.
 */
export function resolveMacroValues(text: string, context: MacroContext): Record<string, string> {
	const values: Record<string, string> = Object.create(null);
	if (!text) return values;
	for (const name of extractMacroNames(text)) {
		const value = resolveMacro(name, context);
		if (value !== undefined) values[name] = value;
	}
	return values;
}

/**
 * Expand all macros in the given text using the provided context. Resolves each referenced
 * name to its value, then defers to the shared `substitute` primitive.
 */
export function expandMacros(text: string, context: MacroContext): string {
	if (!text) return '';
	const authored = applyContextIfs(text, context);
	return substitute(authored, resolveMacroValues(authored, context));
}

function contextToggles(context: MacroContext): ToggleState {
	return context.toggles ?? toggleStates(context.controls, context.customFields);
}

/** One authored text with its `{{if}}` blocks decided by this context's toggles. */
export function applyContextIfs(text: string, context: MacroContext): string {
	return text ? applyIfBlocks(text, contextToggles(context)) : text;
}

/**
 * Decide the `{{if}}` blocks in the stored story text a context carries (card, persona and
 * chat turns) once, where the context is built, so every reader of them agrees. A turn
 * whose whole text was inside a dropped block leaves the path, unless it carries a file.
 */
export function withIfBlocks(context: MacroContext, toggles: ToggleState = contextToggles(context)): MacroContext {
	const apply = (text: string) => applyIfBlocks(text, toggles);
	const character = (c: PromptCharacter): PromptCharacter => ({
		...c,
		traits: Object.fromEntries(Object.entries(c.traits).map(([key, value]) =>
			[key, typeof value === 'string' ? apply(value) : value])) as CharacterTraits,
		...(c.greetings ? { greetings: c.greetings.map(apply) } : {}),
		...(c.storyNotes ? { storyNotes: apply(c.storyNotes) } : {})
	});
	return {
		...context,
		toggles,
		...(context.resolvedCharacters ? { resolvedCharacters: context.resolvedCharacters.map(character) } : {}),
		...(context.resolvedPersona ? { resolvedPersona: character(context.resolvedPersona) } : {}),
		...(context.chatMessages ? {
			chatMessages: context.chatMessages.flatMap((message) => {
				const content = apply(message.content);
				if (content === message.content) return [message];
				return content.trim() || message.attachments?.length ? [{ ...message, content }] : [];
			})
		} : {})
	};
}

/** Standalone engine templates also accept the older card spelling for the character. */
export function expandPromptTemplate(text: string, context: MacroContext): string {
	return expandMacros(text.replace(LEGACY_CHARACTER_REF, '{{char}}'), context);
}

/**
 * Resolve a single macro name to its value, or undefined when nothing here answers it.
 *
 * Engine macros resolve FIRST and always win, so a preset control reusing an engine name (a
 * stray {{user}} control, say) is ignored rather than allowed to shadow the engine value.
 * The Prompt Builder flags such a control in the UI as well.
 */
function resolveMacro(name: string, context: MacroContext): string | undefined {
	const outlet = outletMacroName(name);
	if (outlet !== undefined) return Object.hasOwn(context.lorebookOutlets ?? {}, outlet)
		? context.lorebookOutlets![outlet] : '';
	const side = sidePromptMacroName(name);
	if (side !== undefined) return Object.hasOwn(context.sidePrompts ?? {}, side) ? context.sidePrompts![side] : '';
	const cbs = resolveCardCbs(name, { seed: context.chatMessages?.map((message) => message.id).join('|') ?? '' });
	if (cbs !== undefined) return cbs;
	const canonical = MACROS.find((macro) => macro.engine && macro.name.toLowerCase() === name.toLowerCase())?.name;
	if (canonical && canonical !== name) return resolveMacro(canonical, context);
	const { resolvedPersona, resolvedCharacters } = context;
	if (name === 'authorsNote') return context.authorsNote ?? '';
	const withMacros = (text: string) => expandFieldMacros(text, context);

	// Structural macros belong to prompt-assembly, which preserves their native roles. Empty
	// here is the fallback for one reached through nested expansion.
	if (STRUCTURAL_MACROS.includes(name)) {
		return '';
	}

	// {{chatHistoryLastN}} is the EXPLICIT way to get a shortened history, as inline
	// transcript text. Nothing ever caps {{chatHistory}} behind the author's back.
	const lastN = cappedHistoryTurns(name);
	if (lastN !== undefined) {
		return renderTranscript(
			context.chatMessages ?? [],
			resolvedPersona?.name || 'User',
			resolvedCharacters?.[0]?.name || 'Narrator',
			lastN,
			resolvedPersona ? resolvedPersona.pronouns ?? {} : undefined
		);
	}

	// Data system macros. With nothing resolved they resolve empty (still not shadowable).
	switch (name) {
		case 'model':
			return context.model ?? '';
		case 'user':
		case 'userLower': {
			const userName = resolvedPersona?.name || context.fallbackNames?.user || '';
			return name === 'userLower' ? userName.toLowerCase() : userName;
		}
		case 'surname':
			return resolvedPersona?.pronouns?.surname?.trim() ?? '';
		case 'char':
		case 'charLower': {
			const charName = resolvedCharacters?.[0]?.name || context.fallbackNames?.char || '';
			return name === 'charLower' ? charName.toLowerCase() : charName;
		}
		case 'sub':
			return resolvedPersona ? personaPronouns(resolvedPersona.pronouns).subjective.trim() : '';
		case 'obj':
			return resolvedPersona ? personaPronouns(resolvedPersona.pronouns).objective.trim() : '';
		case 'poss':
			return resolvedPersona ? personaPronouns(resolvedPersona.pronouns).possessive.trim() : '';
		case 'ref':
			return resolvedPersona ? personaPronouns(resolvedPersona.pronouns).reflexive.trim() : '';
		case 'poss_p':
			return resolvedPersona
				? personaPronouns(resolvedPersona.pronouns).possessivePronoun.trim()
				: '';
		case 'lastMessage':
			return lastTurnText(context);
		case 'lastUserMessage':
			return lastTurnText(context, 'user');
		case 'lastCharMessage':
			return lastTurnText(context, 'assistant');
		case 'persona':
			return formatPersona(resolvedPersona ?? null, resolvedCharacters?.[0]?.name || 'Narrator');
		case 'character':
			return withMacros(formatCharacters(
				resolvedCharacters ?? [],
				resolvedPersona?.name || 'User',
				context.exampleSeparator ?? DEFAULT_EXAMPLE_SEPARATOR,
				resolvedPersona ? resolvedPersona.pronouns ?? {} : undefined
			));
		case 'lorebook':
			// Scanned and rendered ONCE, when the context was built, so every re-resolve inside
			// one assembly prints the same block and the trace stored on the turn names exactly
			// the entries that shaped it. Rolling Trigger % here instead would give the budget
			// trim's re-resolves a fresh set of entries each pass.
			return context.lorebook ?? '';
		case 'memory':
			// Chat-memory recall, pre-rendered by the prompt builder. Empty when memory is
			// off, so the macro simply vanishes from the prompt.
			return stripMacroComments(context.memory ?? '');
		// The reader's own clock, read here at substitution time exactly as SillyTavern reads
		// it: these resolve in the browser, and a model told the time should be told the time
		// where the person typing is, not where the server happens to be racked. Their locale
		// is deliberately NOT followed - the formatters above say why.
		case 'time':
			return formatClock();
		case 'date':
			return formatLongDate();
		case 'weekday':
			return formatWeekday();
		case 'isotime':
			return formatIsoTime();
		case 'isodate':
			return formatIsoDate();
	}

	// {{mesExamples}} is block-formatted separately from the other per-field macros: <START>
	// markers split the raw field into blocks, each re-headered with the preset's separator,
	// so the budget trim can drop the oldest blocks the same way it drops history turns.
	// {{mesExamplesRaw}} is the same field with none of that: what the card wrote, with only
	// self-refs and macros expanded. Deliberately outside the trim, because raw means raw.
	if (name === 'mesExamples' || name === 'mesExamplesRaw') {
		const char = resolvedCharacters?.[0];
		const raw = char?.traits.exampleDialogue;
		if (!char || !raw) return '';
		const personaName = resolvedPersona?.name || 'User';
		const pronouns = resolvedPersona ? resolvedPersona.pronouns ?? {} : undefined;
		if (name === 'mesExamplesRaw') return withMacros(expandSelfRefs(raw, char.name, personaName, pronouns));
		return withMacros(formatExampleDialogue(raw, {
			separator: context.exampleSeparator ?? DEFAULT_EXAMPLE_SEPARATOR,
			dropOldest: context.droppedExampleBlocks ?? 0,
			charName: char.name,
			personaName,
			personaPronouns: pronouns
		}));
	}

	// Per-field character macros: the bound character's field value (self-refs and macros
	// expanded), with no labels or framing, so the preset author supplies the wrapping. Engine-resolved,
	// so a stray control can't shadow them.
	const fieldKey = Object.hasOwn(CHARACTER_FIELD_MACROS, name) ? CHARACTER_FIELD_MACROS[name] : undefined;
	if (fieldKey) {
		const char = resolvedCharacters?.[0];
		if (!char) return '';
		const raw = char.traits[fieldKey];
		if (!raw) return '';
		return withMacros(expandSelfRefs(
			raw,
			char.name,
			resolvedPersona?.name || 'User',
			resolvedPersona ? resolvedPersona.pronouns ?? {} : undefined
		));
	}

	// Everything else is a preset macro: pov, genre, content_rating and anything an author
	// wires up, resolved from the active preset's controls. The default preset seeds these,
	// so it doubles as the reference example. Unknown names stay literal so typos surface.
	const custom = resolveCustomControl(name, context);
	if (custom !== undefined) return custom;

	return undefined;
}

/**
 * The newest turn's text, optionally the newest of one role: the shared body of
 * {{lastMessage}} / {{lastUserMessage}} / {{lastCharMessage}}. Inline text, never a
 * native turn: none of the three removes anything from {{chatHistory}}, so a preset that
 * uses one is quoting a turn the history also carries. Self-refs resolve live, exactly as
 * they do in an injected turn or a transcript.
 */
function lastTurnText(context: MacroContext, role?: 'user' | 'assistant'): string {
	const msgs = context.chatMessages ?? [];
	for (let i = msgs.length - 1; i >= 0; i--) {
		if (role && msgs[i].role !== role) continue;
		return expandPromptSelfRefs(msgs[i].content, context);
	}
	return '';
}

/**
 * Fill the macros written inside card text the preset places: engine values and the active
 * preset's controls, one layer deep, so a field naming itself or another field cannot recurse.
 * Structural macros and unknown names stay literal; self-refs are already expanded.
 */
function expandFieldMacros(text: string, context: MacroContext): string {
	if (context.insideCardField) return text;
	const values: Record<string, string> = Object.create(null);
	for (const name of extractMacroNames(text)) {
		const folded = name.toLowerCase();
		if (STRUCTURAL_MACROS.some((structural) => structural.toLowerCase() === folded)) continue;
		const value = resolveMacro(name, { ...context, insideCardField: true });
		if (value !== undefined) values[name] = value;
	}
	return Object.keys(values).length ? substitute(text, values) : text;
}

/**
 * Resolve a macro against the active preset's custom controls.
 * Returns undefined (macro stays literal) if no control binds to this name.
 */
function resolveCustomControl(name: string, context: MacroContext): string | undefined {
	const control = context.controls?.find((c) => c.macro === name);
	if (!control) return undefined;
	const formatted = applyContextIfs(formatControlForPrompt(control, context.customFields?.[name]), context);
	if (!formatted) return formatted;

	// A control's injected text is author-owned prompt text, so engine macros inside it should
	// behave like the same macros written directly in the surrounding item. Resolve exactly one
	// nested engine layer here. Other control names and unknown macros deliberately stay literal:
	// following those would make control-to-control cycles possible and turn substitution into
	// unbounded recursion. Structural macros resolve through their existing empty fallback rather
	// than smuggling native-role chat messages into an inline control value.
	const engineValues: Record<string, string> = {};
	for (const nestedName of extractMacroNames(formatted)) {
		const foldedName = nestedName.toLowerCase();
		if (!SYSTEM_MACROS.some(name => name.toLowerCase() === foldedName) && cappedHistoryTurns(nestedName) === undefined) {
			continue;
		}
		// A card field reached from inside a control keeps its control macros literal, so a
		// control and a field that name each other cannot recurse.
		const value = resolveMacro(nestedName, { ...context, toggles: contextToggles(context), controls: undefined });
		if (value !== undefined) engineValues[nestedName] = value;
	}
	return substitute(formatted, engineValues);
}

/**
 * Expand the live identity macros stored inside character fields and chat rows. The optional
 * pronoun object distinguishes "an old persona with no stored values" (pass {}) from "there
 * is no persona" (omit it). Case- and whitespace-tolerant to match imported-card variants.
 */
export function expandSelfRefs(
	text: string,
	charName: string,
	userName: string,
	userPronouns?: PersonaForms,
	mode: CardTextMode = 'prompt'
): string {
	if (!text) return text;
	const values: Record<string, string> = {
		char: charName,
		charLower: charName.toLowerCase(),
		user: userName,
		userLower: userName.toLowerCase()
	};
	if (userPronouns !== undefined || mode !== 'display') {
		const pronouns = userPronouns === undefined ? null : personaPronouns(userPronouns);
		values.sub = pronouns?.subjective.trim() ?? '';
		values.obj = pronouns?.objective.trim() ?? '';
		values.poss = pronouns?.possessive.trim() ?? '';
		values.ref = pronouns?.reflexive.trim() ?? '';
		values.poss_p = pronouns?.possessivePronoun.trim() ?? '';
		values.surname = userPronouns?.surname?.trim() ?? '';
	}
	const template = expandCardCbs(text, { mode, seed: text }).replace(LEGACY_CHARACTER_REF, '{{char}}');
	return substitute(template, values, mode);
}

export function expandPromptSelfRefs(
	text: string, context: MacroContext, mode: CardTextMode = 'prompt'
): string {
	const { resolvedCharacters, resolvedPersona } = context;
	return expandSelfRefs(applyContextIfs(text, context), resolvedCharacters?.[0]?.name || 'Narrator',
		resolvedPersona?.name || 'User', resolvedPersona ? resolvedPersona.pronouns ?? {} : undefined, mode);
}

export function expandAuthorsNote(
	chatNote: string | undefined, characterNote: CharacterAuthorsNote | undefined, context: MacroContext
): string {
	return expandPromptSelfRefs(resolveAuthorsNote(chatNote, characterNote), context);
}

/** Display keeps inline comments visible; prompts and lorebook matching use the core above. */
export function displaySelfRefs(text: string, char: string, user: string, pronouns?: PersonaForms): string {
	return expandSelfRefs(text, char, user, pronouns, 'display');
}

/** Split a raw example-dialogue field into individual blocks on <START> markers
 *  (SillyTavern's convention, case-insensitive). Trims each block and drops empties;
 *  a field with no markers is a single block. Empty/whitespace input yields []. */
export function splitExampleBlocks(raw: string): string[] {
	if (!raw?.trim()) return [];
	return stripMacroComments(raw)
		.split(/<START>/gi)
		.map((block) => block.trim())
		.filter((block) => block.length > 0);
}

/**
 * Format a character's raw example-dialogue field into the form actually sent: split into
 * blocks on <START>, optionally drop the oldest `dropOldest` blocks (the context-budget
 * trim's signal), prefix each surviving block with the preset's separator as its own header
 * line (skipped when the separator is empty), join blocks with a blank line between them, and
 * finally expand {{char}}/{{user}} self-refs once over the whole result.
 */
function formatExampleDialogue(
	raw: string,
	opts: {
		separator: string;
		dropOldest?: number;
		charName: string;
		personaName: string;
		personaPronouns?: PersonaForms;
	}
): string {
	let blocks = splitExampleBlocks(raw);
	if (opts.dropOldest && opts.dropOldest > 0) blocks = blocks.slice(opts.dropOldest);
	if (blocks.length === 0) return '';
	const formatted = opts.separator ? blocks.map((block) => `${opts.separator}\n${block}`) : blocks;
	return expandSelfRefs(
		formatted.join('\n\n'),
		opts.charName,
		opts.personaName,
		opts.personaPronouns
	);
}

/**
 * Format a single character/persona into lines. The name leads as a plain field; the
 * enclosing preset tag (e.g. <Character> / <Protagonist>) supplies the framing, so no
 * markdown headers here.
 */
function formatSingleCharacter(
	name: string,
	traits: CharacterTraits,
	permanentTraits: PermanentTraitDef[],
	charName: string,
	userName: string,
	exampleSeparator: string,
	userPronouns?: PersonaForms,
	storyNotes?: string
): string[] {
	const lines: string[] = [`**Name:** ${name}`];

	// Only the descriptive sheet fields ride the blob; the opening message, instructions and
	// metadata are placed by their own macros, so they're never dumped here.
	for (const { key, label, inBlob } of permanentTraits) {
		if (!inBlob) continue;
		const raw = traits[key];
		if (!raw) continue;
		// The example-dialogue field is fixed text here (not trimmable), but still normalized:
		// <START> markers become the same separator-headed blocks the {{mesExamples}} macro emits.
		const value =
			key === 'exampleDialogue'
				? formatExampleDialogue(raw, {
						separator: exampleSeparator,
						charName,
						personaName: userName,
						personaPronouns: userPronouns
					})
				: expandSelfRefs(raw, charName, userName, userPronouns);
		if (!value) continue;
		lines.push(`**${label}:** ${value}`);
	}

	if (storyNotes?.trim()) {
		lines.push(
			`**Story Notes:** ${expandSelfRefs(storyNotes.trim(), charName, userName, userPronouns)}`
		);
	}

	return lines;
}

/**
 * The active persona's description and nothing else, matching SillyTavern's {{persona}}. The
 * name is not part of it: {{user}} already places that, and a preset author who wants both
 * writes both. Personas are a single free-text field (PERMANENT_TRAITS.persona), so there is
 * no sheet to format here the way {{character}} has one.
 */
function formatPersona(activePersona: PromptCharacter | null, charName: string): string {
	const description = activePersona?.traits.description;
	if (!description) return '';
	return expandSelfRefs(
		description,
		charName,
		activePersona.name,
		activePersona.pronouns ?? {}
	);
}

/**
 * Format the active character into a single headerless sheet. A chat binds one character, so
 * this resolves to a single sheet; the array is walked defensively and would stack multiple
 * name-led sheets rather than lose any.
 */
function formatCharacters(
	characters: PromptCharacter[],
	userName: string,
	exampleSeparator: string,
	userPronouns?: PersonaForms
): string {
	return characters
		.filter((char) => char.name)
		.map((char) =>
			formatSingleCharacter(
				char.name,
				char.traits,
				PERMANENT_TRAITS.character,
				char.name,
				userName,
				exampleSeparator,
				userPronouns,
				char.storyNotes
			).join('\n')
		)
		.join('\n\n');
}

/**
 * The turns `{{chatHistory}}` injects: the whole chat path minus `excludedIds`
 * (memory-archived + budget-trimmed). ONE function, because the injection and the budget
 * trim's history token count must never be able to disagree about which turns those are.
 *
 * `{{chatHistory}}` carries every turn, including the newest, and the three
 * `{{last*Message}}` macros are plain inline text that take nothing away from here. Handing
 * the newest turn to a second structural macro instead is what lets a turn fall between the
 * two and vanish, and what makes the trim price turns the other macro carried.
 * Messages are returned whole so an injection keeps its attachments.
 */
export function historyTurns(
	messages: Message[] | undefined,
	excludedIds: Set<string> | undefined
): Message[] {
	if (!messages || messages.length === 0) return [];
	return excludedIds?.size ? messages.filter((m) => !excludedIds.has(m.id)) : messages;
}
