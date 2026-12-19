/** Domain types for chat and messages */

import type { LorebookTrace } from '#lib/lorebook/types.ts';
import type { BackgroundConfig } from '#lib/types/background.ts';
import { normalizeBackgroundConfig } from '#lib/types/background.ts';
import { normalizeReminderProgress } from '#lib/memory/reminders.ts';
import { normalizeAndroidVoice, type AndroidVoiceChoice } from '#shared/android-speech.ts';
import type { PersonaPortrait } from '#shared/persona-version.ts';

export interface Chat {
	conversationVersion?: number;
	id: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	rootMessageId: string | null;
	activeLeafId: string | null;
	/** Legacy canon marker, preserved when reading, copying and repairing stored chats.
	 *  Independent of activeLeafId, which controls the visible conversation. */
	canonLeafId: string | null;
	settings: ChatSettings | null;
	/** The library character this chat is bound to (ST-style: one chat, one character). */
	characterId: string | null;
	/** The character version this chat plays against: the ONLY input to which variant
	 *  every request from this chat uses, whatever the library's active version happens
	 *  to be. Per-chat and durable: switching is an explicit, reversible act made from
	 *  the composer's setup chip. Null = follow the entry's live data (unversioned
	 *  characters and legacy chats). */
	characterVersionId: string | null;
	/** Starred in the chats panel, which floats favorites into their own section above
	 *  the time groups. Same meaning as a library entry's favorite flag. */
	isFavorite: boolean;
	/** Chat-specific feature state, as an opaque JSON string (or null). The server
	 *  never parses this column (see server/db.ts mapChat), so it round-trips exactly
	 *  as written. Always go through `normalizeChatFeatureState` to read it; never
	 *  inspect the string directly. */
	featureState: string | null;
}

/** Everything the chats panel shows about a chat that isn't on the chat row itself,
 *  aggregated server-side so no message text crosses the wire (see
 *  server/db.ts `getChatListStats`). `path` counts visible turns; `total` counts all
 *  turns; `versions` counts every saved version in modern chats. Legacy snapshots
 *  omit `versions` and count their forest rows in `total`. */
export interface ChatListStats {
	path: number;
	total: number;
	versions?: number;
	lastAt: number | null;
}

/** A chat's memory weight, asked for before a duplicate offers to carry it along. */
export interface ChatMemoryFootprint {
	enabled: boolean;
	episodes: number;
}

/**
 * Whether duplicating this chat has a question to ask at all.
 *
 * A chat with no memory in any form is copied on the spot; anything else raises the dialog.
 * Both doors that duplicate (the Chats panel's row and the composer's `/duplicate`) read
 * this, because two spellings of the same rule end with one door asking and the other
 * quietly deciding for the user.
 */
export function duplicateAsksAboutMemory(footprint: ChatMemoryFootprint): boolean {
	return footprint.enabled || footprint.episodes > 0;
}

/** A legacy name + color for a branch, anchored on the message that heads it.
 *  `color` is a palette key (see branch-labels.ts), not a raw CSS color, so it stays
 *  theme-independent. */
export interface BranchLabel {
	name: string;
	color: string;
}

export interface ChatSettings {
	model?: string;
	systemPrompt?: string;
	temperature?: number;
	maxTokens?: number;
}

/**
 * A chat's own background, kept separately from the app-wide background.
 *
 * `enabled` false keeps the scene the reader built while the app's is back in force, so
 * the Scene switch is a switch and not a way to lose an afternoon's tuning.
 */
export interface ChatScene {
	enabled: boolean;
	background: BackgroundConfig;
}

/** Per-chat state for the composer features and this chat's own
 *  scene. Persisted on Chat.featureState as an opaque JSON string. Always read through
 *  normalizeChatFeatureState, never constructed by hand except via
 *  DEFAULT_CHAT_FEATURE_STATE.
 *
 *  A stored blob may still carry a `steering` object. Steering notes live in their own rows
 *  (`steering_notes`, src/lib/types/steering.ts) because one object has no room for a scope,
 *  so that key is simply not parsed: the blob still reads fine and drops it on the chat's
 *  next write. */
export interface ChatFeatureState {
	/** Enables the out-of-character prompt in this chat. Absent for older chats. */
	oocMode?: boolean;
	/** Notification checkpoints, anchored to message paths rather than the changing leaf. */
	memoryReminder?: import('#lib/memory/reminders.ts').MemoryReminderProgress;
	/** Persistent, chat-scoped text exposed only through {{authorsNote}}. */
	authorsNote: { text: string };
	/** The last 10 consumed one-shot steering texts, most-recent first, for quick reuse
	 *  from the composer's popover. */
	steeringHistory: string[];
	/** Null while this chat has never been given a scene of its own. */
	scene: ChatScene | null;
	/** The connection this story sends on, claimed from the composer's setup chip. A plain
	 *  connection id, or null to follow whatever the Connections page routes Primary to.
	 *  It covers the story's own calls and nothing else: every engine stays app-wide.
	 *  An id naming a connection that no longer exists resolves to the app's
	 *  too, rather than throwing or being swept (see utils/chat-setup.ts). */
	connection: string | null;
	/** The persona explicitly selected for this story. Null or a deleted persona means
	 *  a choice is required before generation. Only creating a new conversation asks;
	 *  reopening an existing chat keeps its choice. The New chat wizard supplies it at birth. */
	persona: string | null;
	/** The description variant selected for this persona. Older chats follow its first variant. */
	personaVersion?: string;
	/** The preset this story's prompt is built from, or null to follow the app's active one.
	 *  A preset is one document, so the claim carries all of it: the items, the controls the
	 *  macros expand against, the regex rules it ships and its own prompt options. Stamped at
	 *  birth from the character's defaultPresetId seed and otherwise only from the setup chip.
	 *  Resolved like `connection`: a deleted preset reads as no claim. */
	preset: string | null;
	/** The character's native Android voice at the time this chat was created. */
	androidVoice?: AndroidVoiceChoice;
	/** Lorebooks this story attached for itself, claimed from the setup chip. **The one claim
	 *  that ADDS rather than replaces**: these ride on top of the books the shelf switched into
	 *  every chat and the ones this chat's character and persona link, so an empty list is a
	 *  chat that adds nothing and never a chat with no lore. Nothing stamps it at birth.
	 *  Resolved like every other lorebook link: an id naming a deleted book is skipped rather
	 *  than swept (architecture/lorebook.md). */
	lorebooks: string[];
	/** Lorebooks this story leaves out, the other half of the claim above: a book switched
	 *  into every chat, or linked by this chat's character or persona, plays here unless its
	 *  id sits in this list. Nothing else can exempt one story from a book the wider setup
	 *  brings. Applied last, so it outranks every layer including the list above it. */
	mutedLorebooks: string[];
	/** This chat's own preset controls, by preset id. A preset with no entry reads every
	 *  control on its author's default. Absent until the reader first touches one. */
	presetControls?: Record<string, ChatPresetControls>;
}

export interface ChatPresetControls {
	/** Macro name → the raw stored value. */
	values: Record<string, unknown>;
	/** The author's setup adopted as the baseline; absent = the per-control defaults. */
	setup?: string;
}

function defaultChatFeatureState(): ChatFeatureState {
	return {
		authorsNote: { text: '' },
		steeringHistory: [],
		scene: null,
		connection: null,
		persona: null,
		preset: null,
		lorebooks: [],
		mutedLorebooks: []
	};
}

export const DEFAULT_CHAT_FEATURE_STATE: ChatFeatureState = defaultChatFeatureState();

function normalizeAuthorsNote(raw: unknown): ChatFeatureState['authorsNote'] {
	const note = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	return {
		// The former enabled flag is ignored: content alone determines activation.
		text: typeof note.text === 'string' ? note.text : ''
	};
}

/** Shared by db-sourced generation and reactive previews; blank notes resolve empty. */
export function chatAuthorsNote(chat: Pick<Chat, 'featureState'> | null | undefined): string {
	const note = normalizeChatFeatureState(chat?.featureState).authorsNote;
	return note.text.trim() ? note.text : '';
}

function normalizeSteeringHistory(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(0, 10);
}

/** A claimed id, or null for "follow the app". Absent in every blob written before a chat
 *  could claim anything, which is why this needs no migration: missing reads as null. */
function normalizeClaimedId(raw: unknown): string | null {
	return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** A claimed id list, empty for "adds nothing". Absent in every blob written before a chat
 *  could attach lorebooks, which is why this needs no migration either. */
function normalizeClaimedIds(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

function normalizePresetControls(raw: unknown): ChatFeatureState['presetControls'] {
	if (!raw || typeof raw !== 'object') return undefined;
	const entries: [string, ChatPresetControls][] = [];
	for (const [presetId, held] of Object.entries(raw as Record<string, unknown>)) {
		if (!held || typeof held !== 'object') continue;
		const { values, setup } = held as Partial<ChatPresetControls>;
		const claimed = normalizeClaimedId(setup);
		entries.push([presetId, {
			values: values && typeof values === 'object' ? values : {},
			...(claimed ? { setup: claimed } : {})
		}]);
	}
	return entries.length ? Object.fromEntries(entries) : undefined;
}

/** One preset's control values as a chat row holds them. The generation path reads this off
 *  the fresh row; reactive surfaces go through `presetControlsStore`. */
export function chatPresetValues(
	chat: Pick<Chat, 'featureState'> | null | undefined,
	presetId: string | null
): Record<string, unknown> {
	const held = presetId ? normalizeChatFeatureState(chat?.featureState).presetControls?.[presetId] : null;
	return held?.values ?? {};
}

/** A chat with no scene of its own reads as null, which is what "follows the app's" is.
 *  A stored one is coerced through the same normalizer the background store uses. */
export function normalizeChatScene(raw: unknown): ChatScene | null {
	if (!raw || typeof raw !== 'object') return null;
	const stored = raw as Partial<ChatScene>;
	return {
		enabled: stored.enabled === true,
		background: normalizeBackgroundConfig(stored.background)
	};
}

/** Parse + sanitize a chat's feature_state column value: a JSON string (the normal
 *  wire shape), an already-parsed object (tests, or a caller that unwrapped it
 *  already), or null. Whitelists enums, clamps depth, caps history. Anything
 *  corrupt or missing degrades to DEFAULT_CHAT_FEATURE_STATE rather than throwing.
 *  This is the sanctioned exception to fail-loud (same convention as the settings
 *  stores' readSetting): pure and store-import-free so the generation path
 *  (reading straight from the db) and chatStore's reactive path agree exactly. */
export function normalizeChatFeatureState(raw: unknown): ChatFeatureState {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		try {
			value = JSON.parse(raw);
		} catch {
			return defaultChatFeatureState();
		}
	}
	if (value === null || typeof value !== 'object') {
		return defaultChatFeatureState();
	}
	const obj = value as Record<string, unknown>;
	const memoryReminder = normalizeReminderProgress(obj.memoryReminder);
	const persona = normalizeClaimedId(obj.persona);
	const personaVersion = persona ? normalizeClaimedId(obj.personaVersion) : null;
	const androidVoice = normalizeAndroidVoice(obj.androidVoice);
	const presetControls = normalizePresetControls(obj.presetControls);
	return {
		...(memoryReminder ? { memoryReminder } : {}),
		...(obj.oocMode === true ? { oocMode: true } : {}),
		authorsNote: normalizeAuthorsNote(obj.authorsNote),
		steeringHistory: normalizeSteeringHistory(obj.steeringHistory),
		scene: normalizeChatScene(obj.scene),
		connection: normalizeClaimedId(obj.connection),
		persona,
		...(personaVersion ? { personaVersion } : {}),
		preset: normalizeClaimedId(obj.preset),
		...(androidVoice ? { androidVoice } : {}),
		lorebooks: normalizeClaimedIds(obj.lorebooks),
		mutedLorebooks: normalizeClaimedIds(obj.mutedLorebooks),
		...(presetControls ? { presetControls } : {})
	};
}

/** Move `text` to the front of a steering history (deduping an exact repeat instead
 *  of adding a second copy), capped at 10 entries. Pure. Used when a one-shot note
 *  is consumed (see chatStore.pushSteeringHistory). */
export function pushSteeringHistoryEntry(history: string[], text: string): string[] {
	return [text, ...history.filter((entry) => entry !== text)].slice(0, 10);
}

/**
 * Attach one book to a chat's own claim, or take it off. Pure, so the rule below is testable
 * without a store (see chatStore.toggleChatLorebook).
 *
 * **Attaching clears a mute on the same book.** The two lists answer one question from
 * opposite ends, and an id sitting in both would read on screen as a book this story attached
 * while the resolver, which subtracts last, left it out of every prompt.
 */
export function withLorebookClaim(
	state: ChatFeatureState,
	bookId: string,
	on: boolean
): ChatFeatureState {
	if (!on) return { ...state, lorebooks: state.lorebooks.filter((id) => id !== bookId) };
	return {
		...state,
		lorebooks: state.lorebooks.includes(bookId) ? state.lorebooks : [...state.lorebooks, bookId],
		mutedLorebooks: state.mutedLorebooks.filter((id) => id !== bookId)
	};
}

/**
 * Take one book back out of a chat's finished list, or let it back in. The twin of the
 * transform above, and the reason there are two of them: the invariant is a property of the
 * pair of lists, so a door that wrote one of them by hand is the door that loses it.
 *
 * **Muting clears this chat's own claim on the same book.** Same rule from the other end.
 */
export function withLorebookMute(
	state: ChatFeatureState,
	bookId: string,
	on: boolean
): ChatFeatureState {
	if (!on) return { ...state, mutedLorebooks: state.mutedLorebooks.filter((id) => id !== bookId) };
	return {
		...state,
		lorebooks: state.lorebooks.filter((id) => id !== bookId),
		mutedLorebooks: state.mutedLorebooks.includes(bookId)
			? state.mutedLorebooks
			: [...state.mutedLorebooks, bookId]
	};
}

/** One file the user attached to a chat message. Images only for now; the kind
 *  field leaves room for other media without another schema change. */
export interface MessageAttachment {
	kind: 'image';
	/** Server-relative path (images/chat/<file>). Render via imageService/fileUrl. */
	path: string;
}

export interface Message {
	selectedVariantId?: string;
	revision?: number;
	position?: number;
	variants?: MessageVariant[];
	/** Prompt-only synthetic scene marker; never persisted as a message. */
	memorySceneId?: string;
	id: string;
	chatId: string;
	parentId: string | null;
	role: 'user' | 'assistant' | 'system';
	content: string;
	/** Kept in the transcript, excluded from model history and memory extraction. */
	excludedFromPrompt?: boolean;
	/** A saved navigation point in this chat, independent of prompt inclusion. */
	isBookmarked?: boolean;
	/** The persona this message was sent with, captured at send time. Locks attribution
	 *  so changing the global active persona never re-labels past messages. User messages
	 *  only; null for assistant/system and for messages created before this was tracked. */
	personaId: string | null;
	/** Portrait at send time. Null records an empty portrait. Missing uses legacy attribution. */
	personaPortrait?: PersonaPortrait | null;
	/** Legacy branch name and color, preserved in saved chats and shown in search. */
	branchLabel: BranchLabel | null;
	thinking: string | null;
	/** Images the user sent with this turn (paths under images/chat/ on the server).
	 *  Null for text-only messages. Vision-capable providers inline them at request time. */
	attachments: MessageAttachment[] | null;
	createdAt: number;
	/** Last rewrite that changed what this turn says. Chat memory compares its summaries
	 *  against this stamp, so a minor edit deliberately leaves it alone (see below). */
	editedAt: number | null;
	/** Last rewrite the user marked as minor: a typo, punctuation, nothing a summary of the
	 *  turn would record differently. Kept apart from `editedAt` so the transcript can still
	 *  show the turn as edited without costing the summary that covers it. */
	minorEditedAt: number | null;
	/** Inactive legacy metadata retained for existing messages and backups. */
	spriteLabel: string | null;
	model: string | null;
	provider: string | null;
	tokensPrompt: number | null;
	tokensCompletion: number | null;
	finishReason: string | null;
	/** Wall-clock duration of the live generation that produced this assistant turn
	 *  (request start → stream complete), in ms. Null for user/system turns, seeded
	 *  greetings, and pre-feature messages. An imported turn carries it when the source
	 *  file recorded start and finish stamps. */
	generationMs: number | null;
	/** The wait before the model said anything: request start → the first streamed token of
	 *  either kind, in ms. Null wherever nobody measured it, which includes every
	 *  non-streamed call, since no token arrives to be the first one. A continuation never
	 *  rewrites it: this turn started speaking once. */
	firstTokenMs: number | null;
	/** How long this turn spent reasoning, in ms, accumulated across continuations the way
	 *  `generationMs` is. Null for a model that does not reason and for every turn nobody
	 *  measured. Measured here as the span the reasoning stream occupied; an imported turn
	 *  carries the exporter's own figure instead, which is a different measurement of the
	 *  same thing (architecture/sillytavern-interchange.md). */
	reasoningMs: number | null;
	/** What the lorebook scan decided for the generation that produced this turn: which entries
	 *  reached the prompt, the keys that pulled them in and the turn they matched in, and why an
	 *  entry that could have fired did not. Null for every turn nobody scanned for (user and
	 *  system rows, seeded greetings, imported chats, anything written before this was kept).
	 *  A continuation deliberately leaves it alone: it records the scan that opened the turn. */
	lorebook: LorebookTrace | null;
	siblingIndex: number;
}

/** Current state of an active chat.
 *
 *  Both message fields are FLAT, and deliberately so: every surface reads either the
 *  branch on screen (`activePath`) or the whole forest (`allMessages`), and each resolves
 *  the parent links it needs for itself. A materialized tree here would be rebuilt on
 *  every open, every landed reply and every sync, for readers that do not exist. */
export interface ChatState {
	chat: Chat;
	activePath: Message[];
	allMessages: Message[];
	/** The message revision `allMessages` stands at, from the server's per-chat counter.
	 *  What the next `getMessagesDelta` call hands back as `sinceRev`, so a refresh costs
	 *  the rows that changed instead of the transcript. */
	messagesRev: number;
}

/** What changed in a chat after the rev the client already holds, or the whole transcript
 *  when there is no usable baseline (`sinceRev` null, or a rev this database never issued).
 *  `chat` is the row as it stood in that same read, so its leaf is always among the rows. */
export type MessagesDelta =
	| { rev: number; chat: Chat; full: true; messages: Message[] }
	| { rev: number; chat: Chat; full: false; upserts: Message[]; deletedIds: string[] };

export interface ReasoningTiming {
	startedAt: number;
	lastTokenAt: number;
	active: boolean;
}

/** The generation in flight, and the chat that owns it.
 *
 *  Deliberately NOT a field of ChatState: a stream belongs to the chat that started it,
 *  never to whatever the reader happens to be looking at. Move it back inside the chat
 *  state and a mid-generation chat switch does two things at once: the running reply's
 *  tokens spill into the transcript the reader just opened, and the rest of the app reads
 *  as idle, which unlocks a second generation over the same abort controller. */
export interface ChatStream {
	chatId: string;
	/** Request start time, shared by live timers even when the transcript remounts. */
	startedAt: number;
	content: string;
	thinking: string;
	/** Visible reasoning phase, retained across transcript remounts. */
	reasoningTiming: ReasoningTiming | null;
	/** Assistant turn a continue is streaming into: its bubble renders the live tail
	 *  instead of the streaming indicator. Null while a fresh reply streams. */
	continuingMessageId: string | null;
	/** A swipe/regeneration streams in this turn's place without changing its saved text. */
	replacingMessageId: string | null;
	/** Set while an opening scene is being written. The transcript paints the streaming
	 *  bubble ALONE: an opening is a new beginning beside the ones already there, not a
	 *  turn after them, so leaving the path on screen would read as a reply to it. */
	openingScene: boolean;
	/** Set while the provider refused the start of this generation and the same request is
	 *  being retried (503 on Google AI Studio). `until` is when the current wait ends. */
	retry?: { service: string; status: number; attempt: number; max: number; until: number } | null;
}

/** Action to take after editing a message */
/** The two things an edit can mean, chosen before the editor opens (Edit vs Branch): rewrite
 *  the turn in place, or copy its history into a separate chat ending at that turn. There is no
 *  third "rewrite and delete everything below" action any more: a branch reaches the same
 *  outcome without destroying the timeline it forks from. */
export type EditAction = 'save_only' | 'create_branch';

/** Action to take when deleting a message */
export type DeleteAction = 'this_only' | 'with_descendants';

/** Action to take when regenerating a response */
export type RegenerateAction = 'replace' | 'add_variant';

export type MessageVariant = Omit<Message, 'id' | 'chatId' | 'parentId' | 'role' | 'siblingIndex' | 'variants' |
	'selectedVariantId' | 'revision' | 'position'> & { id: string; messageId: string };
