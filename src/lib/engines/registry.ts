/**
 * Engines are the app's built-in AI machinery: Chat Memory, Threads, Opening Scene,
 * Steering, Spellcheck, Impersonate, OOC and Side Prompts. Each engine is its own deep
 * system; this registry is their shared identity for the Engines settings
 * page: what the engine does, whether it makes model calls (every
 * calling engine has a routing point on the Connections page), which editable
 * templates drive it, and its app-wide on/off switch.
 *
 * Pure data plus tiny accessors: no engine logic lives here. An engine's id
 * doubles as its debug-panel source label (`sourceColor` in debug/format.ts).
 * The prompt field descriptors are the single source for the inline prompt
 * editor in the Engines settings page.
 *
 * There is no fixed-sampling table here: an engine runs on its connection's own
 * generation settings, because overriding the settings of a connection you
 * deliberately assigned makes assigning it pointless.
 *
 * A feature that needs bespoke UI or a bespoke pipeline is an engine. See
 * architecture/engines.md.
 */
import { featurePromptsStore, type FeaturePromptKey } from '#lib/stores/featurePrompts.svelte.ts';

export type EngineId =
	| 'threads'
	| 'memory'
	| 'opening-scene'
	| 'steering'
	| 'spellcheck'
	| 'impersonate'
	| 'ooc'
	| 'side-prompts';

export interface EnginePromptField {
	key: FeaturePromptKey;
	label: string;
	hint: string;
	/**
	 * Macros the template is useless without: the editor warns when an edit drops one.
	 *
	 * Not every missing macro matters (a template that stops mentioning {{char}} is a style
	 * choice), so this lists only the ones whose absence makes the call meaningless while
	 * still returning something plausible. The engine that owns the template throws on the
	 * same condition; this is the earlier, gentler half of the same rule.
	 */
	requires?: string[];
}

export interface EngineDef {
	/** Also the engine's `source` label on LLM calls in the prompt debug panel. */
	id: EngineId;
	name: string;
	icon: 'threads' | 'brain' | 'sparkles' | 'compass' | 'checkCircle' | 'mask' | 'robot' | 'image' | 'scroll';
	/** One line for the engine's row: what it does, nothing about cost or trigger. */
	summary: string;
	/** The tooltip beside the engine's name in the detail view: what it does and when it fires. */
	description: string;
	/**
	 * Whether this engine makes model calls of its own. Every calling engine is a
	 * routing point: its connection is assigned directly and visibly on the
	 * Connections page (`connectionStore.assignments`). Steering and OOC add text to the
	 * story generation, so they have no connection to assign.
	 */
	makesCalls: boolean;
	/** Editable templates, in the inline prompt-editor field format. */
	prompts: EnginePromptField[];
	/** The engine's app-wide on/off switch. Off leaves stored data intact and only makes
	 *  the runtime inert (no recall/extraction, no on-demand run, no per-turn sidecar). */
	enabled: { get(): boolean; set(value: boolean): void };
}

export const ENGINES: EngineDef[] = [
	{
		id: 'threads', name: 'Threads', icon: 'threads',
		summary: 'Turns selected scenes into a fictional fandom feed',
		description: 'Select individual messages in Make and generate a fictional audience discussion. Threads are saved separately from the roleplay and never change its prompt.',
		makesCalls: true,
		prompts: [
			{ key: 'threads', label: 'Fandom instructions', hint: 'Directs the audience, tone, language and discussion size. Selected messages and the JSON format are supplied automatically.' },
			{ key: 'threadsSummary', label: 'Story summary instructions', hint: 'Used when a story round first leaves the full-text window. The saved scene is supplied automatically. Changes apply to new summaries.' }
		],
		enabled: { get: () => featurePromptsStore.threadsEnabled, set: (value) => featurePromptsStore.setThreadsEnabled(value) }
	},
	{
		id: 'memory',
		name: 'Chat Memory',
		icon: 'brain',
		summary: 'Creates chapters, arcs and volumes',
		description: 'Select a range of messages, generate and review a chapter, then save it to replace the original turns in the prompt. Combine chapters into arcs and arcs into volumes from Memory. Saved summaries remain active even when this generation engine is off.',
		makesCalls: true,
		prompts: [
			{ key: 'memoryScene', label: 'Chapter', hint: 'Instructions sent with the selected messages.' },
			{ key: 'memoryArc', label: 'Arc', hint: 'Instructions sent with the selected chapters.' },
			{ key: 'memoryVolume', label: 'Volume', hint: 'Instructions sent with the selected arcs.' }
		],
		enabled: {
			get: () => featurePromptsStore.memoryEnabled,
			set: (value) => featurePromptsStore.setMemoryEnabled(value)
		}
	},
	{
		id: 'opening-scene',
		name: 'Opening Scene',
		icon: 'sparkles',
		summary: 'Writes another way for a story to open',
		description:
			'Writes an opening scene through the full story pipeline, with preset, character, persona, lorebooks and memory all in place. It lands beside the card’s own greetings as one more beginning to swipe between, and fires only when you ask for it.',
		makesCalls: true,
		prompts: [
			{
				key: 'openingScene',
				label: 'Opening scene direction',
				hint: "Directs the opening scene. {{idea}} is the direction you typed, or a request to surprise you when you left it empty; {{scenario}} stays the character card's own field."
			}
		],
		enabled: {
			get: () => featurePromptsStore.openingSceneEnabled,
			set: (value) => featurePromptsStore.setOpeningSceneEnabled(value)
		}
	},
	{
		id: 'steering',
		name: 'Steering',
		icon: 'compass',
		summary: 'Injects your composer guidance into the story prompt',
		description:
			'Injects the guidance you type in the composer straight into the story prompt. It makes no call of its own, the text rides the generation you were already sending.',
		makesCalls: false,
		prompts: [
			{
				key: 'steeringWrapper',
				label: 'Guidance wrapper',
				hint: 'Wraps your composer guidance before it goes into the story prompt. {{steering}} is the text you typed.'
			}
		],
		enabled: {
			get: () => featurePromptsStore.steeringEnabled,
			set: (value) => featurePromptsStore.setSteeringEnabled(value)
		}
	},
	{
		id: 'spellcheck',
		name: 'Spellcheck',
		icon: 'checkCircle',
		summary: 'Fixes your composer draft, keeping its voice',
		description:
			'Fixes spelling, grammar and awkward phrasing in your composer draft, keeping its meaning and voice. Runs only when you trigger it.',
		makesCalls: true,
		prompts: [
			{
				key: 'spellcheck',
				label: 'Correction prompt',
				hint: 'Sent to fix your draft. {{draft}} is the composer text being corrected.'
			}
		],
		enabled: {
			get: () => featurePromptsStore.spellcheckEnabled,
			set: (value) => featurePromptsStore.setSpellcheckEnabled(value)
		}
	},
	{
		id: 'impersonate',
		name: 'Impersonate',
		icon: 'mask',
		summary: 'Expands a short draft into a full message',
		description:
			'Expands a short composer draft into a full in-character message written from your perspective. Runs only when you trigger it.',
		makesCalls: true,
		prompts: [
			{
				key: 'impersonate',
				label: 'Expansion prompt',
				hint: 'Uses only chat history and this prompt, independently of the roleplay preset. {{draft}} is the composer text. Define the narrative person and writing style directly in this prompt.'
			}
		],
		enabled: {
			get: () => featurePromptsStore.impersonateEnabled,
			set: (value) => featurePromptsStore.setImpersonateEnabled(value)
		}
	},
	{
		id: 'ooc',
		name: 'OOC',
		icon: 'robot',
		summary: 'Switches the conversation to out-of-character replies',
		description: 'Use the robot button in the composer to toggle OOC for the current chat. Send your message as usual.',
		makesCalls: false,
		prompts: [{ key: 'ooc', label: 'OOC prompt', hint: 'Inserted before the latest user message while OOC is on for this chat.' }],
		enabled: {
			get: () => featurePromptsStore.oocEnabled,
			set: (value) => featurePromptsStore.setOocEnabled(value)
		}
	},
	{
		id: 'side-prompts',
		name: 'Side Prompts',
		icon: 'scroll',
		summary: 'Runs your own prompts over a range of messages',
		description:
			'Run one of your prompts with /sideprompt name 1-60, review the answer and save it to the chat. Put {{side::name}} in your preset to print it. Runs only when you ask; saved answers stay in the prompt while this is off.',
		makesCalls: true,
		prompts: [],
		enabled: {
			get: () => featurePromptsStore.sidePromptsEnabled,
			set: (value) => featurePromptsStore.setSidePromptsEnabled(value)
		}
	}
];

export function engineById(id: EngineId): EngineDef {
	const def = ENGINES.find((e) => e.id === id);
	if (!def) throw new Error(`Unknown engine: ${id}`);
	return def;
}

