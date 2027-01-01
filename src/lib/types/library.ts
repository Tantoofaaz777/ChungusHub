/** Domain types for the character/persona library. Lorebooks live in `#lib/lorebook`. */
import type { PortraitFocus } from '#lib/utils/portrait-focus.ts';
import type { RegexRule } from '#lib/utils/regex-rules.ts';
import type { CharacterCardMetadata } from './character-card';
import type { CharacterAuthorsNote } from '../../../shared/character-authors-note';
import type { AndroidVoiceChoice } from '#shared/android-speech.ts';
import type { PersonaPortrait } from '#shared/persona-version.ts';

/** Type discriminator for library entries */
export type LibraryEntryType = 'character' | 'persona';

/** Legacy image reference retained when reading existing library data. */
export interface CharacterSprite {
	path: string;
	label: string;
}

/** The five grammatical forms exposed by the persona pronoun macros. */
export interface PersonaPronouns {
	subjective: string;
	objective: string;
	possessive: string;
	reflexive: string;
	possessivePronoun: string;
}

/** What the persona macros read besides the name: the pronoun forms and the surname. */
export type PersonaForms = Partial<PersonaPronouns> & { surname?: string };

export function personaForms(identity: Pick<LibraryEntryIdentity, 'pronouns' | 'surname'>): PersonaForms {
	return { ...identity.pronouns, surname: identity.surname };
}

/** Identity fields used by character/persona library entries */
export interface LibraryEntryIdentity {
	name: string;
	/**
	 * In-story name for characters and personas; exported as V3 nickname.
	 * The library uses `name`; prompt macros and speaker labels use this when non-blank.
	 */
	alias?: string;
	/** Chungus-only persona pronouns. Absent personas read as the neutral defaults. */
	pronouns?: Partial<PersonaPronouns>;
	/** Persona family name, printed by `{{surname}}` only; `{{user}}` never carries it. */
	surname?: string;
	/** Path to image stored in app data folder */
	imageUrl?: string;
	/** User-defined tags for organization */
	tags?: string[];
	/** Inactive legacy image fields. Retained for old data; no gallery or sprite runtime. */
	gallery?: string[];
	sprites?: CharacterSprite[];
	defaultSprite?: string;
	/**
	 * Where every avatar box aims inside the portrait (`#lib/utils/portrait-focus`). Absent
	 * means the shipped centred cover. Belongs to the portrait, so it is dropped whenever the
	 * default portrait is replaced. Persona versions can override both in their own data.
	 */
	portraitFocus?: PortraitFocus;
	/**
	 * The find & replace a character carries with it, characters only. Identity rather than
	 * data on purpose: it belongs to the card as a whole and no version of it, so a rule keeps
	 * working when the reader switches variants and nothing has to be copied into a new one.
	 * They run after the reader's own and the preset's, while a chat is with this character
	 * (`rulesWithCarried`), and the reader's per-rule switch is a sparse override on the Regex
	 * page, exactly like a preset's.
	 */
	regexRules?: RegexRule[];
}

/** The character or persona name used inside a story. Titles may be long organizational labels, while
 * this stays short enough for dialogue and speaker chrome. Blank aliases deliberately fall
 * back to the existing name so every pre-alias entry behaves exactly as before. */
export function storyRoleName(identity: Pick<LibraryEntryIdentity, 'name' | 'alias'>): string {
	return identity.alias?.trim() || identity.name;
}

/** Data payload for a library entry */
export interface LibraryEntryData {
	traits: CharacterTraits;
	/** Optional override stored on a persona's version row. */
	personaPortrait?: PersonaPortrait;
	/** Portable card metadata and assets, versioned with the character's content. */
	cardMetadata?: CharacterCardMetadata;
	/** Custom labels for default traits - overrides the default label text */
	traitLabels?: Partial<Record<TraitKey, string>>;
	/** Default traits that have been hidden/deleted */
	hiddenTraits?: TraitKey[];
	/** Optional organizational category per default trait (editor layout only) */
	traitCategories?: Partial<Record<TraitKey, string>>;
	/**
	 * Alternate opening messages (SillyTavern `alternate_greetings`). Characters only.
	 * When a chat is created with this character, the First Message becomes the opening
	 * message and these become sibling branches of it, swipeable in the chat.
	 */
	alternateGreetings?: string[];
	/**
	 * Ids of standalone lorebooks linked to this entry. Both characters and personas can link
	 * books; a chat injects the books linked by its bound character + the active persona.
	 * The books themselves live in the `lorebooks` table (see `#lib/lorebook`).
	 */
	lorebookIds?: string[];
}

/** A character or persona saved to the global library */
export interface LibraryEntry {
	id: string;
	type: LibraryEntryType;
	identity: LibraryEntryIdentity;
	data: LibraryEntryData;
	/**
	 * The version being edited. Characters mirror all their data into it; personas mirror their description.
	 * Absent = unversioned: the entry has no version rows and behaves exactly as before
	 * versions existed. When set, every save of `data` is mirrored into that row, so all
	 * version rows (parked and active) always hold real, current content.
	 */
	activeVersionId?: string;
	/**
	 * What a new chat with this character starts on (characters only), set from the editor's
	 * New Chat Defaults card. Each one is a SEED: it stamps the chat at birth and has no say
	 * after that, so moving one never touches a story already under way, and what a chat is
	 * actually played with is its own state alone.
	 *
	 * Unset defaults follow the app's Primary connection, its active preset and the device's
	 * TTS settings.
	 *
	 * These are deliberately siblings of `data` rather than fields inside it, so they
	 * never mirror into a version row and never reach a card export.
	 */
	/** Legacy settings kept for compatibility with older library data. */
	defaultPersonaId?: string;
	defaultVersionId?: string;
	defaultConnectionId?: string;
	defaultPresetId?: string;
	defaultAndroidVoice?: AndroidVoiceChoice;
	/** Private note for an unversioned character. */
	characterAuthorsNote?: CharacterAuthorsNote;
	isFavorite: boolean;
	createdAt: number;
	updatedAt: number;
}

/** One seed above, named: what the editor's New Chat Defaults rows and the store's setter
 *  pass around. */
export type ChatDefaultKey =
	| 'defaultPersonaId'
	| 'defaultConnectionId'
	| 'defaultPresetId'
	| 'defaultAndroidVoice';

/**
 * One named variant in the library ("pirate", "castle guard", "calmer take", …).
 * Versions are peers, not a linear history: the user forks before changing, switches
 * freely, and chats pin the exact variant they were played with. Identity stays on the
 * entry. A persona version may override the default portrait and its framing.
 */
export interface CharacterVersion {
	id: string;
	entryId: string;
	name: string;
	data: LibraryEntryData;
	/** Private note for this character version, separate from the exported card data. */
	characterAuthorsNote?: CharacterAuthorsNote;
	createdAt: number;
	updatedAt: number;
}

export interface CharacterTraits {
	personality: string;
	description: string;
	background: string;
	/**
	 * Character-only permanent fields (see PERMANENT_TRAITS). Optional so personas and
	 * legacy entries stay valid; treated as empty strings when absent.
	 */
	firstMessage?: string;
	creator?: string;
	creatorNotes?: string;
	scenario?: string;
	exampleDialogue?: string;
	/** The card's own system-prompt override (SillyTavern `system_prompt`). */
	systemPrompt?: string;
	/** Instructions injected after chat history (SillyTavern `post_history_instructions`). */
	postHistoryInstructions?: string;
	/** Free-form version tag for the card (SillyTavern `character_version`). */
	characterVersion?: string;
}

export type TraitKey = keyof CharacterTraits;

/**
 * A permanent field: always present on an entry, shown in a fixed order under a fixed
 * category, and never deletable, renamable, or movable to another category.
 */
export interface PermanentTraitDef {
	key: TraitKey;
	label: string;
	/**
	 * The per-field preset macro that places this field in the prompt (SillyTavern-style,
	 * e.g. {{description}}). Absent = pure metadata with no macro (never independently sent).
	 */
	macro?: string;
	/**
	 * Whether this field is part of the whole-sheet {{character}} blob. Blob members are the
	 * descriptive profile; the opening message, instructions and metadata ride only their own
	 * macro instead. Personas have no blob: {{persona}} is their one description, verbatim.
	 */
	inBlob?: boolean;
	/**
	 * The field seeds the chat directly (the opening message becomes the first turn), so it
	 * reaches the AI as context regardless of any preset macro: it's never "not sent".
	 */
	seedsChat?: boolean;
}

/**
 * Permanent trait fields per entry type, in display order. Characters use the full
 * character-card set; personas keep the single description.
 *
 * `inBlob` marks the four descriptive fields the {{character}} blob dumps; the array order
 * is that blob's output order. Every field also carries its own macro so a preset can place
 * it individually. That pairing is what drives the editor's "Not sent to AI" indicator.
 */
export const PERMANENT_TRAITS: Record<LibraryEntryType, PermanentTraitDef[]> = {
	character: [
		{ key: 'description', label: 'Description', macro: 'description', inBlob: true },
		{ key: 'personality', label: 'Personality', macro: 'personality', inBlob: true },
		{ key: 'scenario', label: 'Scenario', macro: 'scenario', inBlob: true },
		{ key: 'exampleDialogue', label: 'Examples of dialogue', macro: 'mesExamples', inBlob: true },
		{ key: 'firstMessage', label: 'First Message', macro: 'charFirstMessage', seedsChat: true },
		{ key: 'systemPrompt', label: 'System Prompt', macro: 'charPrompt' },
		{ key: 'postHistoryInstructions', label: 'Post-History', macro: 'charInstruction' },
		{ key: 'characterVersion', label: 'Character Version', macro: 'charVersion' },
		{ key: 'creator', label: 'Created by', macro: 'charCreator' },
		{ key: 'creatorNotes', label: "Creator's Notes", macro: 'charCreatorNotes' }
	],
	// Personas are a single free-text field (see PersonasView). Everything the
	// protagonist needs lives in this one description, placed verbatim by {{persona}}.
	persona: [{ key: 'description', label: 'Persona Description', macro: 'persona' }]
};

/** The whole-sheet blob macro per entry type: the badge treats its presence as "field sent". */
export const BLOB_MACRO: Record<LibraryEntryType, string> = {
	character: 'character',
	persona: 'persona'
};

/**
 * The editable fields of a fresh or imported character/persona, before it becomes a
 * committed LibraryEntry. Both character and persona share this shape.
 */
export interface LibrarySeed {
	id: string;
	name: string;
	alias?: string;
	cardMetadata?: CharacterCardMetadata;
	/** Path to image stored in app data folder */
	imageUrl?: string;
	/** User-defined tags for organization in library */
	tags?: string[];
	traits: CharacterTraits;
	/** Custom labels for default traits - overrides the default label text */
	traitLabels?: Partial<Record<TraitKey, string>>;
	/** Default traits that have been hidden/deleted */
	hiddenTraits?: TraitKey[];
	/** Alternate opening messages (characters only) */
	alternateGreetings?: string[];
	/** Rules the card carries (characters only); see `LibraryEntryIdentity.regexRules`. */
	regexRules?: RegexRule[];
}

/** Create empty character seed with defaults */
export function createEmptyCharacter(): LibrarySeed {
	return {
		id: crypto.randomUUID(),
		name: '',
		traits: {
			personality: '',
			description: '',
			background: ''
		}
	};
}

/** Create empty persona seed with defaults */
export function createEmptyPersona(): LibrarySeed {
	return {
		id: crypto.randomUUID(),
		name: '',
		traits: {
			personality: '',
			description: '',
			background: ''
		}
	};
}
