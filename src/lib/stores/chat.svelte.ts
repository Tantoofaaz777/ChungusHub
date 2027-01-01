import type { Chat, Message, ChatState, ChatStream, MessagesDelta } from '#lib/types/chat.ts';
import type { LLMRetryNotice } from '#lib/types/llm.ts';
import {
	DEFAULT_CHAT_FEATURE_STATE,
	normalizeChatFeatureState,
	pushSteeringHistoryEntry,
	withLorebookClaim,
	withLorebookMute,
	type ChatFeatureState
} from '#lib/types/chat.ts';
import { db } from '#lib/services/database.ts';
import { captureEditorRows, retainEditorChanges } from '#lib/utils/retain-local-changes.ts';
import { llmStatus, stopGeneration } from '#lib/services/transport.ts';
import { findActivePath } from '#lib/utils/message-tree.ts';
import { chatPersonaClaim, chatPersonaVersionClaim, chatPresetClaim } from '#lib/utils/chat-setup.ts';
import { formatDate } from '#lib/utils/date.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
import { chatCastStore } from '#lib/stores/chatCast.svelte.ts';
import { uiStore } from '#lib/stores/ui.svelte.ts';
import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
import { trackReasoning } from '#lib/utils/reasoning-time.ts';
import { CoalescedTask } from '#lib/utils/coalesced-task.ts';
import { streamPaintBudget } from '#lib/utils/stream-paint-budget.ts';
import { nextMemoryReminder, type ReminderCount } from '#lib/memory/reminders.ts';
import type { SceneMessage } from '#shared/memory-scenes.ts';
import { normalizeAndroidVoice } from '#shared/android-speech.ts';
import type { NewChatChoices } from '#lib/utils/new-chat-setup.ts';
import type { LibraryEntryData } from '#lib/types/library.ts';

/** A reply being written for a chat by someone other than this page. */
type ForeignGeneration = { chatId: string; requestId: string; startedAt: number };

/** How often a held `liveElsewhere` re-asks whether it is still true. Matches the cadence the
 *  line it feeds is re-rendered at, so the notice and the fact behind it move together. */
const LIVE_RECHECK_MS = 30_000;

class ChatStore {
	chats = $state<Chat[]>([]);
	activeChatId = $state<string | null>(null);
	currentChatState = $state<ChatState | null>(null);
	/** Covers navigation from the click, including saving edits before the chat is read. */
	openingChatId = $state<string | null>(null);
	/** A newly created chat awaiting its explicit persona choice. */
	personaSelectionChatId = $state<string | null>(null);
	private selectionTicket = 0;
	/** The one generation in flight, tagged with the chat that owns it. Null when idle. */
	stream = $state<ChatStream | null>(null);
	/** A display-only copy. Raw received text above is never delayed or truncated. */
	private streamPreview = $state<ChatStream | null>(null);
	// Paced by what a repaint of the live reply costs (stream-paint-budget.ts).
	private streamPaint = new CoalescedTask(() => streamPaintBudget.delay());
	/** A reply being written for a chat that THIS page never asked for: one it started before
	 *  a reload, or one another device is running. Found by asking the server, since a
	 *  generation outlives the socket but not the page's memory of it. Without this the chat
	 *  reads as idle and the send is refused with no Stop to reach. `startedAt` is derived
	 *  from the server's own elapsed figure, so it is comparable to this machine's clock.
	 *  Always written through `setLiveElsewhere`, which owns the re-ask that ends it. */
	liveElsewhere = $state<ForeignGeneration | null>(null);
	private liveRecheck: ReturnType<typeof setInterval> | null = null;
	/** Only the latest status read for a chat may publish. Stream transitions and Stop
	 *  invalidate older snapshots, including one that was describing our own request. */
	private liveStatusReads = new Map<string, symbol>();
	/** A sync hint that arrived mid-stream, replayed once the stream ends. */
	private missedSyncWhileStreaming = false;
	/** Claimed by every transcript load, so an answer coming back after a newer load has
	 *  already published can tell that it describes an older moment. See `overtaken`. */
	private loadTicket = 0;
	/** Navigation paints from the loaded tree immediately; writes retain click order. */
	private leafWrites = new Map<string, Promise<void>>();

	private async flushLeafWrites(chatId: string): Promise<void> {
		let pending: Promise<void> | undefined;
		while ((pending = this.leafWrites.get(chatId))) await pending.catch(() => {});
	}

	/** Select a loaded branch without waiting for the network. Failed writes reconcile
	 *  from the server, while a later click always gets the last write in the queue. */
	async navigateToLeaf(leafId: string): Promise<void> {
		const state = this.currentChatState;
		if (!state || state.chat.id !== this.activeChatId || !state.allMessages.some((m) => m.id === leafId)) return;
		const chatId = state.chat.id;
		++this.loadTicket; // A read started before this choice must never publish over it.
		state.chat = { ...state.chat, activeLeafId: leafId };
		state.activePath = findActivePath(state.allMessages, leafId);
		this.chats = this.chats.map((c) => c.id === chatId ? { ...c, activeLeafId: leafId } : c);
		void this.refreshMemory(state.chat, state.allMessages);

		const previous = this.leafWrites.get(chatId) ?? Promise.resolve();
		const write = previous.catch(() => {}).then(() => db.updateChatActiveLeaf(chatId, leafId, { touchUpdatedAt: false }));
		this.leafWrites.set(chatId, write);
		let failed = false;
		let failure: unknown;
		try {
			await write;
		} catch (error) {
			failed = true;
			failure = error;
		} finally {
			if (this.leafWrites.get(chatId) === write) this.leafWrites.delete(chatId);
		}
		if (failed) {
			// A newer queued choice owns the view; only reconcile when this was the last one.
			if (!this.leafWrites.has(chatId) && this.activeChatId === chatId) await this.loadChatState(chatId);
			throw failure;
		}
	}

	activeChat = $derived(this.chats.find((c) => c.id === this.activeChatId) ?? null);
	sortedChats = $derived([...this.chats].sort((a, b) => b.updatedAt - a.updatedAt));

	/** The in-flight generation only when the chat on screen is the one that owns it:
	 *  everything the transcript is allowed to paint. Null while a reply streams into a
	 *  chat the reader has left, which is what keeps those tokens out of this one. */
	visibleStream = $derived(
		this.stream && this.stream.chatId === this.currentChatState?.chat.id ? this.stream : null
	);

	/** Only this copy feeds Markdown, regex, live token counts and scroll measurements. */
	get visibleStreamPreview(): ChatStream | null {
		return this.stream && this.streamPreview?.chatId === this.currentChatState?.chat.id ? this.streamPreview : null;
	}

	/** The foreign reply only when it belongs to the chat on screen AND this page is not the
	 *  one writing it: a generation this page owns already paints its own stream and carries
	 *  its own Stop, so announcing it a second time would be the same reply reported twice. */
	visibleLiveElsewhere = $derived(
		this.liveElsewhere &&
			this.liveElsewhere.chatId === this.currentChatState?.chat.id &&
			this.stream?.chatId !== this.liveElsewhere.chatId
			? this.liveElsewhere
			: null
	);

	// Title scheme: "<character name> - YYYY-MM-DD", carrying the app's one numeric date
	// shape rather than a second recipe. The character anchors whose story it is wherever
	// a title shows on its own; the creation date sets chats apart. Year-first is doing
	// more than reading unambiguously here: a title is a STORED string, so the chats
	// panel's Title sort compares it as text, and this is what makes that sort group by
	// character and then run chronologically inside each one.
	// A missing or unnamed entry falls back to just the date.
	private generateChatTitle(characterId: string, when: number = Date.now()): string {
		const datePrefix = formatDate(when);

		const name = characterLibraryStore.entries
			.find((e) => e.id === characterId)
			?.identity.name?.trim();

		return name ? `${name} - ${datePrefix}` : datePrefix;
	}

	/** Load the global chat list. Boot always lands on the welcome screen with no
	 *  active chat (a character only becomes active once the user actually opens a
	 *  chat), so we deliberately don't auto-select or restore one here. */
	async loadAllChats(): Promise<void> {
		this.chats = await db.getAllChats();
		this.activeChatId = null;
		this.currentChatState = null;
		this.personaSelectionChatId = null;
		memoryStore.clear();
	}

	/** Create a fresh chat with the selections collected by the New chat flow. */
	async createChat(options: { characterId: string; personaId?: string } & NewChatChoices): Promise<string> {
		const now = Date.now();
		const { characterId } = options;
		const entry = characterLibraryStore.entries.find((e) => e.id === characterId);
		if (!entry || entry.type !== 'character') throw new Error('Choose a character from your library.');
		const versions = characterLibraryStore.versionsFor(characterId);
		const characterVersionId = options.characterVersionId ?? versions[0]?.id ?? null;
		if (characterVersionId && !versions.some((version) => version.id === characterVersionId)) {
			throw new Error('Choose an available version of this card.');
		}
		const personaId = options.personaId ?? null;
		if (personaId && !characterLibraryStore.personas.some((p) => p.id === personaId)) {
			throw new Error('Choose a persona from your library.');
		}
		const personaVersion = personaId ? this.personaVersionForSelection(personaId, options.personaVersionId) : undefined;
		const connectionId = entry.defaultConnectionId ?? null;
		const presetId = entry.defaultPresetId ?? null;
		const androidVoice = normalizeAndroidVoice(entry.defaultAndroidVoice);
		const characterData = characterLibraryStore.dataForVersion(entry, characterVersionId);
		const backgroundPath = characterData.cardMetadata?.backgroundPath;
		const chat: Chat = {
			conversationVersion: 2,
			id: crypto.randomUUID(),
			title: this.generateChatTitle(characterId),
			createdAt: now,
			updatedAt: now,
			rootMessageId: null,
			activeLeafId: null,
			canonLeafId: null,
			settings: null,
			characterId,
			characterVersionId,
			isFavorite: false,
			featureState:
				personaId || connectionId || presetId || backgroundPath || androidVoice
					? JSON.stringify({
							...DEFAULT_CHAT_FEATURE_STATE,
							persona: personaId,
							...(personaVersion ? { personaVersion } : {}),
							connection: connectionId,
							preset: presetId,
							...(androidVoice ? { androidVoice } : {}),
							...(backgroundPath ? { scene: { enabled: true, background: { path: backgroundPath, dim: 0.35, blur: 0 } } } : {})
						})
					: null
		};

		await db.insertChat(chat);
		this.chats = [chat, ...this.chats];
		chatCastStore.setForChat(chat.id, characterId);
		// The chat opens on its greeting: the First Message becomes message 1 and any
		// alternate greetings become its sibling branches (swipeable).
		await this.seedCharacterGreetings(chat, characterData);
		// Seeding writes on the raw object, which the list's state proxy never sees, and
		// Home hides a chat with no root. Replace the row so it hears about the greeting.
		this.chats = this.chats.map((c) =>
			c.id === chat.id ? { ...c, rootMessageId: chat.rootMessageId, activeLeafId: chat.activeLeafId } : c
		);
		await this.selectChat(chat.id);
		if (!personaId && this.activeChatId === chat.id && this.currentChatState?.chat.id === chat.id) {
			this.requestPersonaSelection(chat.id);
		}

		return chat.id;
	}

	/** Lay down the character's First Message + alternate greetings as root-level sibling
	 *  branches, so the chat opens on a greeting the user can swipe between. Records the list
	 *  on the chat as well: a chat still holding exactly it and nothing else is a mirror of the
	 *  card, and a later card edit reaches it (architecture/chat-sessions.md). That record is
	 *  written even for a character with no greetings at all: the empty claim is what lets a
	 *  card that later gains an opening reach the empty chat. */
	private async seedCharacterGreetings(chat: Chat, data: LibraryEntryData): Promise<void> {
		const greetings = [data.traits.firstMessage ?? '', ...(data.alternateGreetings ?? [])]
			.map((g) => g.trim())
			.filter((g) => g.length > 0);
		if (chat.conversationVersion === 2) {
			const root = await db.seedConversationGreetings(chat.id, greetings);
			chat.rootMessageId = root; chat.activeLeafId = root;
			return;
		}
		await db.setChatSeededGreetings(chat.id, greetings);
		if (greetings.length === 0) return;

		const now = Date.now();

		let rootId: string | null = null;
		for (let i = 0; i < greetings.length; i++) {
			const message: Message = {
				id: crypto.randomUUID(),
				chatId: chat.id,
				parentId: null,
				role: 'assistant',
				// Store greetings RAW: {{char}}/{{user}} stay literal and resolve live at
				// display and generation, so changing persona reflows the greeting too.
				content: greetings[i],
				personaId: null,
				branchLabel: null,
				thinking: null,
				attachments: null,
				createdAt: now + i,
				editedAt: null,
				minorEditedAt: null,
				spriteLabel: null,
				model: null,
				provider: null,
				tokensPrompt: null,
				tokensCompletion: null,
				finishReason: null,
				generationMs: null,
				firstTokenMs: null,
				reasoningMs: null,
				// A greeting comes off the card, not out of a generation: no prompt, no scan.
				lorebook: null,
				siblingIndex: i
			};
			await db.insertMessage(message);
			if (i === 0) rootId = message.id;
		}

		if (rootId) {
			await db.updateChat(
				{ id: chat.id, rootMessageId: rootId, activeLeafId: rootId },
				{ touchUpdatedAt: true }
			);
			chat.rootMessageId = rootId;
			chat.activeLeafId = rootId;
		}
	}

	/** Close the visible chat and land on Home. A running stream belongs to its original
	 *  chat independently of this view and is deliberately left intact. Callers use
	 *  messageStore.warnIfNavigationBusy() to protect unfinished prompt preparation/review. */
	async goHome(): Promise<void> {
		const selection = ++this.selectionTicket;
		const personaSelection = this.personaSelectionChatId;
		this.openingChatId = null;
		if (!this.activeChatId) {
			if (personaSelection && uiStore.newChatTargetChatId === personaSelection) uiStore.clearNewChat();
			this.personaSelectionChatId = null;
			uiStore.openWelcome();
			return;
		}
		// Persist any pending lorebook edits before leaving, same as selectChat.
		await lorebookStore.flush();
		if (selection !== this.selectionTicket) return;
		if (personaSelection && uiStore.newChatTargetChatId === personaSelection) uiStore.clearNewChat();
		this.personaSelectionChatId = null;
		this.activeChatId = null;
		this.currentChatState = null;
		memoryStore.clear();
		uiStore.openWelcome();
	}

	async selectChat(chatId: string): Promise<void> {
		if (uiStore.guardBlocksNav()) return;
		const selection = ++this.selectionTicket;
		const previousPersonaSelection = this.personaSelectionChatId;
		this.personaSelectionChatId = null;
		// Opening a chat is the sole trigger that retires the landing screen, and it runs
		// before the early-return, so re-selecting the active chat still dismisses it.
		uiStore.dismissWelcome();
		// Opening any chat also ends an in-flight New chat wizard: either this IS
		// its final step, or the user wandered into an existing story and abandoned it.
		uiStore.clearNewChat();
		if (this.activeChatId === chatId && this.currentChatState?.chat.id === chatId) {
			this.openingChatId = null;
			return;
		}
		this.openingChatId = chatId;
		// A previous selection may itself still be loading. Fall back to the chat
		// actually on screen, rather than another unfinished navigation.
		const previousChatId = this.currentChatState?.chat.id ?? null;
		try {
			// Persist any pending lorebook edits before leaving. Loading is already visible.
			await lorebookStore.flush();
			if (selection !== this.selectionTicket) return;
			this.activeChatId = chatId;
			await this.loadChatState(chatId);
		} catch (e) {
			if (selection !== this.selectionTicket) return;
			// The id is claimed before the load, so a failure leaves the store naming a chat
			// whose state never arrived. Left there, the guard above reads that pair as
			// "already open" and swallows every retry: the row goes dead until a reload, with
			// nothing on screen saying why. Put the reader back where they were and say it.
			this.activeChatId = previousChatId;
			this.personaSelectionChatId = previousPersonaSelection;
			if (previousPersonaSelection) this.requestPersonaSelection(previousPersonaSelection);
			if (previousChatId === null) uiStore.openWelcome();
			toastStore.failed('open that chat', e);
			throw e;
		} finally {
			if (selection === this.selectionTicket) this.openingChatId = null;
		}
	}

	private requestPersonaSelection(chatId: string): void {
		const chat = this.currentChatState?.chat;
		if (!chat?.characterId || chat.id !== chatId) return;
		this.personaSelectionChatId = chatId;
		uiStore.startPersonaSelection(chatId, chat.characterId, () => {
			if (this.personaSelectionChatId !== chatId) return;
			void this.goHome().catch((error) => {
				toastStore.failed('leave the persona selection', error);
				if (this.personaSelectionChatId === chatId) this.requestPersonaSelection(chatId);
			});
		});
	}

	/** Save only this chat's persona. Historical message attribution stays intact. */
	async choosePersona(chatId: string, personaId: string, versionId?: string): Promise<void> {
		if (!characterLibraryStore.personas.some((p) => p.id === personaId)) {
			throw new Error('That persona is no longer in your library.');
		}
		const selection = this.selectionTicket;
		const personaVersion = this.personaVersionForSelection(personaId, versionId);
		await this.updateChatFeatureState(chatId, { persona: personaId, personaVersion });
		const active = this.currentChatState;
		if (active?.chat.id === chatId) void this.refreshMemory(active.chat, active.allMessages);
		if (selection === this.selectionTicket && this.personaSelectionChatId === chatId) {
			this.personaSelectionChatId = null;
			uiStore.clearNewChat();
		}
	}

	private personaVersionForSelection(personaId: string, versionId?: string): string | undefined {
		const versions = characterLibraryStore.versionsFor(personaId);
		if (versionId && !versions.some(version => version.id === versionId)) {
			throw new Error('That version does not belong to this persona.');
		}
		return versionId ?? versions[0]?.id;
	}

	/**
	 * Has this load been overtaken while it was on the wire? Three ways, and none of them
	 * covers another, because the halves they watch move independently:
	 *
	 * - the reader left (another chat, `goHome`, a chat deleted under a sync);
	 * - a newer load published first. Two are routinely in flight, since a mutation awaits
	 *   its own refresh while the replay `endStream` fires runs unawaited beside it, and the
	 *   one that resolves last is not the one that read last;
	 * - `freshMessages` adopted newer rows. It claims no ticket, so only the rev sees it.
	 *
	 * Publishing anyway is not a stale frame the next refresh corrects: a deleted turn comes
	 * back, an edit reverts, and the branch being read moves. The rev alone cannot hold this,
	 * because a swipe moves `active_leaf_id` and no message row at all, so two loads around
	 * one come back at the same rev and the older still wins. Pinned by
	 * [`transcript-refresh.test.ts`](./transcript-refresh.test.ts).
	 */
	private overtaken(ticket: number, chatId: string, rev: number): boolean {
		if (chatId !== this.activeChatId || ticket !== this.loadTicket) return true;
		const state = this.currentChatState;
		return !!state && state.chat.id === chatId && rev < state.messagesRev;
	}

	async loadChatState(chatId: string): Promise<void> {
		const ticket = ++this.loadTicket;
		await this.flushLeafWrites(chatId);
		if (chatId !== this.activeChatId || ticket !== this.loadTicket) return;
		const { chat, messages, rev } = await this.fetchMessages(chatId);
		if (this.publishTranscript(ticket, chat, messages, rev)) void this.refreshLiveElsewhere(chatId);
	}

	/** One guarded publisher for reads and canonical mutation acknowledgements. */
	private publishTranscript(ticket: number, chat: Chat, messages: Message[], rev: number): boolean {
		if (this.overtaken(ticket, chat.id, rev)) return false;

		const activePath = chat.activeLeafId ? findActivePath(messages, chat.activeLeafId) : [];

		this.currentChatState = {
			chat,
			activePath,
			allMessages: messages,
			messagesRev: rev
		};

		// Resolve manual summaries against the current path without blocking publication,
		// so chapter coverage and review markers follow swipes, branches and edits.
		void this.refreshMemory(chat, messages);
		return true;
	}

	/**
	 * The chat's rows, current as of this call: a delta against the rev the loaded state
	 * holds, merged over it, or a full read when this chat is not the loaded one. Always a
	 * NEW array with new objects only for the rows that changed. Callers that snapshot the
	 * result (a pre-delete tree, the mutation-validation rule) keep exactly what they read,
	 * because no later merge mutates it. `chat` is the row from that same server read.
	 */
	private async fetchMessages(chatId: string): Promise<{ chat: Chat; messages: Message[]; rev: number }> {
		const state = this.currentChatState;
		const loaded = state && state.chat.id === chatId ? state : null;
		// Base and rev are captured together, BEFORE the await: another refresh can land
		// while this one is on the wire, and a delta asked "since N" merged over a base
		// that has moved past N would mix two server moments into one array. Pinned to
		// the pair, the result is exactly the server's state at this call's read.
		const baseMessages = loaded ? loaded.allMessages : null;
		const delta = await db.getMessagesDelta(chatId, loaded ? loaded.messagesRev : null);
		if (!delta) throw new Error(`Chat ${chatId} not found`);
		const { chat, rev } = delta;
		return { chat, messages: this.mergeMessageDelta(baseMessages ?? [], delta), rev };
	}

	private mergeMessageDelta(base: Message[], delta: MessagesDelta): Message[] {
		if (delta.full) return delta.messages;
		// `full` is the answer wherever there is no baseline, so a non-full delta implies one.
		if (delta.upserts.length === 0 && delta.deletedIds.length === 0) {
			return base;
		}
		const upserts = new Map(delta.upserts.map((m) => [m.id, m]));
		const deleted = new Set(delta.deletedIds);
		const merged: Message[] = [];
		for (const row of base) {
			if (deleted.has(row.id)) continue;
			const fresh = upserts.get(row.id);
			merged.push(fresh ?? row);
			if (fresh) upserts.delete(row.id);
		}
		// What is left arrived new since the baseline; appending matches insertion order,
		// which is all the full read ever guaranteed (every consumer sorts or walks by id).
		for (const row of delta.upserts) if (upserts.has(row.id)) merged.push(row);
		return merged;
	}

	/**
	 * Bring the OPEN chat's rows current and return them. This is the door behind the
	 * "long operations must re-fetch rather than trust the snapshot" rule
	 * (architecture/chat-sessions.md coupling 4): the same freshness the old
	 * whole-transcript read bought, at the price of what actually changed. The loaded
	 * state adopts the rows only while they were read beside the leaf it already draws
	 * from; a leaf that moved is `loadChatState`'s to publish, together with its rows.
	 */
	async freshMessages(chatId: string): Promise<Message[]> {
		return (await this.freshSnapshot(chatId)).messages;
	}

	/** The chat row and messages from the same fresh delta, reusable within one action. */
	async freshSnapshot(chatId: string): Promise<{ chat: Chat; messages: Message[]; rev: number }> {
		await this.featureStateQueues.get(chatId);
		await this.flushLeafWrites(chatId);
		const { chat, messages, rev } = await this.fetchMessages(chatId);
		const state = this.currentChatState;
		// Strictly newer only: two refreshes in flight resolve in either order, and the
		// later-resolving older one must not roll the state back under the newer. Same leaf
		// only: a delete retreats the leaf server-side, and drawn under the old one these rows
		// are an empty path, the whole transcript blinking out until the next load.
		if (
			state &&
			state.chat.id === chatId &&
			state.messagesRev < rev &&
			state.chat.activeLeafId === chat.activeLeafId
		) {
			state.allMessages = messages;
			state.messagesRev = rev;
			// The path must never hold objects the merge replaced or dropped.
			state.activePath = state.chat.activeLeafId ? findActivePath(messages, state.chat.activeLeafId) : [];
		}
		return { chat, messages, rev };
	}

	/** The mutation returns its canonical delta, so a simple metadata change needs
	 * one round trip. Never apply it over a newer refresh or a different navigation. */
	async setMessageExcludedFromPrompt(chatId: string, messageId: string, excluded: boolean): Promise<void> {
		const turn = this.currentChatState?.chat.id === chatId ? this.currentChatState.allMessages.find(message => message.id === messageId) : null;
		const expected = turn?.selectedVariantId && turn.revision !== undefined
			? { chatId, messageId, variantId: turn.selectedVariantId, expectedRevision: turn.revision } : undefined;
		await this.changeMessageMetadata(chatId, rev => db.setMessageExcludedFromPrompt(messageId, excluded, rev, expected));
	}

	async setMessageBookmarked(chatId: string, messageId: string, bookmarked: boolean): Promise<void> {
		await this.changeMessageMetadata(chatId, rev => db.setMessageBookmarked(messageId, bookmarked, rev));
	}

	private async changeMessageMetadata(chatId: string, mutate: (rev: number | null) => Promise<MessagesDelta>): Promise<void> {
		const base = this.currentChatState?.chat.id === chatId ? this.currentChatState : null;
		const messages = base?.allMessages ?? [];
		const rev = base?.messagesRev ?? null;
		const leaf = base?.chat.activeLeafId;
		const ticket = ++this.loadTicket;
		const delta = await mutate(rev);
		if (this.activeChatId !== chatId) return;
		if (!base || this.currentChatState !== base || base.messagesRev !== rev ||
			base.allMessages !== messages || base.chat.activeLeafId !== leaf || ticket !== this.loadTicket) {
			await this.refreshChat(chatId);
			return;
		}
		const merged = this.mergeMessageDelta(messages, delta);
		if (this.publishTranscript(ticket, delta.chat, merged, delta.rev)) {
			this.chats = this.chats.map(chat => chat.id === chatId ? delta.chat : chat);
		}
	}

	/**
	 * Ask the server whether a reply is being written for this chat by anyone. Runs on every
	 * load of the open chat, which covers all three doors: opening it, a `messages` sync, and
	 * the reconnect resync. Non-blocking and never fatal, like the memory refresh above: a
	 * transcript must still open when the socket is down.
	 */
	private async refreshLiveElsewhere(chatId: string): Promise<void> {
		if (this.stream?.chatId === chatId) {
			this.clearLiveElsewhereFor(chatId);
			return;
		}
		const ticket = Symbol();
		this.liveStatusReads.set(chatId, ticket);
		try {
			const running = (await llmStatus([chatId]))[0];
			// The snapshot may have been overtaken, or a local stream may have started
			// AND ended while the answer was on the wire. Checking the chat alone lets
			// that old answer resurrect our stopped reply as a foreign generation.
			if (this.liveStatusReads.get(chatId) !== ticket || this.currentChatState?.chat.id !== chatId ||
				this.stream?.chatId === chatId) return;
			this.setLiveElsewhere(
				running ? { chatId, requestId: running.requestId, startedAt: Date.now() - running.runningMs } : null
			);
		} catch (e) {
			console.error('[chat] could not ask what is generating:', e);
		} finally {
			if (this.liveStatusReads.get(chatId) === ticket) this.liveStatusReads.delete(chatId);
		}
	}

	private clearLiveElsewhereFor(chatId: string): void {
		this.liveStatusReads.delete(chatId);
		if (this.liveElsewhere?.chatId === chatId) this.setLiveElsewhere(null);
	}

	/**
	 * Hold the foreign reply, and keep a re-ask armed for exactly as long as one is held.
	 *
	 * The answer is a snapshot, and the ending it is waiting for may never be announced: a
	 * generation that finishes WITHOUT writing a turn (a provider error, a stop before its
	 * first token) commits nothing and so broadcasts nothing, and this page is not the one
	 * its frames are addressed to. Nothing would then clear the notice, and the composer
	 * would sit busy over a reply that ended minutes ago. The re-ask runs only while one is
	 * believed live, and the first empty answer disarms it.
	 */
	private setLiveElsewhere(live: ForeignGeneration | null): void {
		this.liveElsewhere = live;
		if (live && !this.liveRecheck) {
			this.liveRecheck = setInterval(() => {
				const open = this.currentChatState?.chat.id;
				// No chat open (goHome, a chat deleted elsewhere): nothing to report it to, and
				// nothing left to re-ask for, so the record and its timer go together.
				if (open) void this.refreshLiveElsewhere(open);
				else this.setLiveElsewhere(null);
			}, LIVE_RECHECK_MS);
		} else if (!live && this.liveRecheck) {
			clearInterval(this.liveRecheck);
			this.liveRecheck = null;
		}
	}

	/**
	 * Stop the reply this page found running rather than started. Cleared here rather than on
	 * the server's word, because an abort ends the request at once and a cancelled generation
	 * with nothing to keep commits nothing and so broadcasts nothing: there is no answer
	 * coming to clear it. A Stop that never landed simply comes back on the next load.
	 */
	stopLiveElsewhere(): void {
		const live = this.visibleLiveElsewhere;
		if (!live) return;
		try {
			stopGeneration(live.requestId);
			this.clearLiveElsewhereFor(live.chatId);
		} catch (e) {
			toastStore.failed('stop that reply', e);
		}
	}

	private memoryRefreshTicket = 0;
	private async refreshMemory(chat: Chat, messages: Message[]): Promise<void> {
		const ticket = ++this.memoryRefreshTicket;
		// Compare publication order rather than raw/proxied message-array identity.
		const stillCurrent = () => ticket === this.memoryRefreshTicket && this.currentChatState?.chat.id === chat.id &&
			this.currentChatState.chat.activeLeafId === chat.activeLeafId;
		try {
			if (!stillCurrent()) return;
			if (memoryStore.activeChatId !== chat.id) await memoryStore.loadForChat(chat.id);
			if (!stillCurrent()) return;
			await memoryStore.syncForPath({
				chatId: chat.id,
				allMessages: messages,
				leafId: chat.activeLeafId,
				characterId: chat.characterId,
				characterVersionId: chat.characterVersionId,
				personaId: chatPersonaClaim(chat),
				personaVersionId: chatPersonaVersionClaim(chat),
				presetClaim: chatPresetClaim(chat)
			});
		} catch (e) {
			console.error('[memory] refresh failed:', e);
		}
	}

	// Called when another device changed chats/messages. Reloads the chat list
	// and the open chat without disturbing an in-progress local stream.
	async syncReload(): Promise<void> {
		// A reload mid-stream would yank the tree out from under the tokens still arriving,
		// so it waits. But the hint is not repeated, so remember it and replay when the
		// stream ends. Dropping it outright left this device stale until the NEXT remote
		// change, which may never come.
		if (this.stream) {
			this.missedSyncWhileStreaming = true;
			return;
		}
		// Captured before the reload swaps the list out. It routes where we land if the
		// active chat turns out to have vanished in the sync.
		const ticket = ++this.listReadTicket;
		const activeId = this.activeChatId;
		const before = captureEditorRows(this.chats);
		const prevCharacterId = this.activeChat?.characterId ?? null;
		const rows = await db.getAllChats();
		if (ticket !== this.listReadTicket) return;
		if (this.stream) { this.missedSyncWhileStreaming = true; return; }
		this.chats = retainEditorChanges(rows, before, this.chats);
		// Navigation or a new chat selected during the read owns the current view.
		if (activeId !== this.activeChatId) return;
		if (this.chats.length === 0) {
			if (this.activeChatId) uiStore.openWelcome();
			this.activeChatId = null;
			this.currentChatState = null;
			this.personaSelectionChatId = null;
			memoryStore.clear();
			return;
		}
		if (this.activeChatId) {
			if (this.chats.some((c) => c.id === this.activeChatId)) {
				await this.refreshCurrentChat();
			} else {
				// The active chat was deleted elsewhere. Fall to another chat of
				// the same character when one survives, else land on welcome: a sync
				// must neither invent new rows nor teleport into an unrelated story.
				const sibling = prevCharacterId && !uiStore.welcomeOpen
					? this.sortedChats.find((c) => c.characterId === prevCharacterId)
					: undefined;
				if (sibling) {
					await this.selectChat(sibling.id);
				} else {
					this.activeChatId = null;
					this.currentChatState = null;
					this.personaSelectionChatId = null;
					memoryStore.clear();
					uiStore.openWelcome();
				}
			}
		}
	}
	private listReadTicket = 0;

	/** Re-read `chatId`: the open transcript when that chat is the one on screen, and its
	 *  row in the chat list either way. The generation paths call this with the chat that
	 *  OWNS the stream rather than refreshCurrentChat, because a reply lands long after it
	 *  was asked for and the reader is free to be elsewhere by then. Refreshing whatever
	 *  is active would leave the chat that actually changed sitting in the list at its old
	 *  time and position, while re-reading a transcript nothing touched. */
	async refreshChat(chatId: string): Promise<void> {
		if (this.activeChatId === chatId) await this.loadChatState(chatId);
		const before = this.chats.find(chat => chat.id === chatId);
		const chat = await db.getChat(chatId);
		if (chat && this.chats.find(row => row.id === chatId) === before) this.chats = this.chats.map((c) => (c.id === chat.id ? chat : c));
	}

	/** The open chat, used by the instant mutations, which cannot span a navigation. */
	async refreshCurrentChat(): Promise<void> {
		if (this.activeChatId) await this.refreshChat(this.activeChatId);
	}

	/**
	 * Delete a chat, immediately and for good: rows, attachment files and chat-scoped
	 * steering notes go in one server call. The asking happened BEFORE this, in the chats
	 * panel's confirm dialog, which states the real message count (the destructive-act
	 * ladder, architecture/ui-shell-settings.md), so this method only refuses the one case no
	 * dialog can cover: a reply still streaming into the very rows about to go.
	 */
	async deleteChat(chatId: string): Promise<void> {
		const chat = this.chats.find((c) => c.id === chatId);
		if (!chat) return;

		// A reply this page is not writing counts the same: the rows it is about to be
		// committed into are the ones being deleted.
		if (this.stream?.chatId === chatId || this.liveElsewhere?.chatId === chatId) {
			toastStore.warning('A reply is still generating in this chat. Wait for it, or stop it first.');
			return;
		}

		// Server first: if the delete fails, nothing on screen has lied about it.
		try {
			await db.deleteChat(chatId);
		} catch (e) {
			toastStore.failed(`delete "${chat.title}"`, e);
			return;
		}
		const wasActive = this.activeChatId === chatId;
		this.chats = this.chats.filter((c) => c.id !== chatId);
		chatCastStore.removeChat(chatId);
		if (wasActive) await this.routeAfterDelete(chat);
	}

	/**
	 * Delete several chats in one pass, immediately and for good. Deliberately NOT a loop
	 * over `deleteChat`: that re-routes the open chat once per row, so a batch containing
	 * the chat you are in can land you inside another chat that is itself still about to
	 * go, and it would refuse the whole selection over one streaming reply. Here the
	 * refusal is per row and the routing happens once, after everything that could go has.
	 *
	 * The asking happened BEFORE this, once, for the whole batch: the chats panel's confirm
	 * states the real chat and message counts (the destructive-act ladder,
	 * architecture/ui-shell-settings.md).
	 */
	async deleteChats(chatIds: string[]): Promise<void> {
		const ids = new Set(chatIds);
		const targets = this.chats.filter((c) => ids.has(c.id));
		if (targets.length === 0) return;

		// One live reply costs its own chat, not the other nineteen.
		const streaming = this.stream ? targets.find((c) => c.id === this.stream?.chatId) : undefined;
		const deletable = streaming ? targets.filter((c) => c.id !== streaming.id) : targets;

		// Server first, row by row: a failure stops the pass with the list still telling the
		// truth about what is left, rather than clearing rows the server kept.
		const gone: string[] = [];
		let failure: { title: string; cause: unknown } | null = null;
		for (const chat of deletable) {
			try {
				await db.deleteChat(chat.id);
				gone.push(chat.id);
			} catch (e) {
				failure = { title: chat.title, cause: e };
				break;
			}
		}

		const wasActive = this.activeChatId !== null && gone.includes(this.activeChatId);
		const active = wasActive ? targets.find((c) => c.id === this.activeChatId) : undefined;
		const goneSet = new Set(gone);
		this.chats = this.chats.filter((c) => !goneSet.has(c.id));
		for (const id of gone) chatCastStore.removeChat(id);
		if (active) await this.routeAfterDelete(active);

		// The vanished rows say the delete happened. These two say what the rows cannot:
		// one chat the batch could not touch, and one that refused.
		if (streaming) {
			toastStore.warning(`"${streaming.title}" was kept: a reply is still generating in it`);
		}
		if (failure) toastStore.failed(`delete "${failure.title}"`, failure.cause);
	}

	/**
	 * Where the reader lands after the chat they were in was deleted. Stays inside its
	 * story: a character chat falls to that character's next-most-recent chat, and a living
	 * character never drops to zero chats: deleting its last one respawns a fresh chat
	 * (greetings and all). Chats without a living character (characterless, or orphaned by a
	 * character deletion) return to the welcome landing, never teleport into an unrelated
	 * story. Called with the row already out of `this.chats`, so the sibling search cannot
	 * pick what was just deleted.
	 *
	 * None of that applies while Home covers the chat (Android's back button leaves it open
	 * underneath): the reader is managing the list, so nothing opens and nothing is born.
	 */
	private async routeAfterDelete(chat: Chat): Promise<void> {
		// The living bound character, or null when the chat had none / it was deleted.
		const characterId =
			!uiStore.welcomeOpen &&
			chat.characterId !== null &&
			characterLibraryStore.entries.some((e) => e.id === chat.characterId)
				? chat.characterId
				: null;
		const sibling = characterId
			? this.sortedChats.find((c) => c.characterId === characterId)
			: undefined;
		if (sibling) {
			await this.selectChat(sibling.id);
		} else if (characterId) {
			await this.createChat({ characterId });
		} else {
			this.activeChatId = null;
			this.currentChatState = null;
			this.personaSelectionChatId = null;
			memoryStore.clear();
			uiStore.openWelcome();
		}
	}

	/** Repin the chat to another version of its bound character. This is the whole
	 *  switch: from here on EVERY request this chat makes (story turns, memory,
	 *  opening scene) plays against the new variant, and the library's own active
	 *  version has no say. Fully reversible: versions are parked rows, so
	 *  this only moves a pointer; nothing already written changes. */
	async setChatCharacterVersion(chatId: string, versionId: string): Promise<void> {
		await db.updateChat({ id: chatId, characterVersionId: versionId }, { touchUpdatedAt: false });
		this.chats = this.chats.map((c) => (c.id === chatId ? { ...c, characterVersionId: versionId } : c));
		if (this.currentChatState?.chat.id === chatId) {
			this.currentChatState = {
				...this.currentChatState,
				chat: { ...this.currentChatState.chat, characterVersionId: versionId }
			};
		}
	}

	async updateChatTitle(chatId: string, title: string): Promise<void> {
		await db.updateChat({ id: chatId, title });
		this.chats = this.chats.map((c) => (c.id === chatId ? { ...c, title } : c));
		if (this.currentChatState?.chat.id === chatId) {
			this.currentChatState = {
				...this.currentChatState,
				chat: { ...this.currentChatState.chat, title }
			};
		}
	}

	/** Star/unstar a chat. Deliberately does not touch updatedAt (server-side too): a
	 *  star is bookkeeping, not activity, and must not reshuffle the list under the user. */
	async toggleChatFavorite(chatId: string): Promise<void> {
		const chat = this.chats.find((c) => c.id === chatId);
		if (!chat) return;
		const isFavorite = !chat.isFavorite;
		await db.updateChatFavorite(chatId, isFavorite);
		this.chats = this.chats.map((c) => (c.id === chatId ? { ...c, isFavorite } : c));
		if (this.currentChatState?.chat.id === chatId) {
			this.currentChatState = {
				...this.currentChatState,
				chat: { ...this.currentChatState.chat, isFavorite }
			};
		}
	}

	/** Copy a chat into a new one and drop it at the top of the list. The copy itself is
	 *  one server-side transaction (`db.duplicateChat`: whole message forest, branch
	 *  labels, pointers, feature state, memory on request); this only pulls the finished
	 *  row into the list so nothing has to reload. Deliberately does NOT open the copy:
	 *  duplicating is a filing action, and yanking the user out of what they were reading
	 *  would be a different one. Returns the new chat's id. */
	async duplicateChat(chatId: string, options: { includeMemory: boolean }): Promise<string> {
		const source = this.chats.find((c) => c.id === chatId);
		if (!source) throw new Error(`duplicateChat: no chat with id ${chatId}`);

		const newChatId = await db.duplicateChat({
			chatId,
			title: this.copyTitle(source.title),
			includeMemory: options.includeMemory
		});
		await this.registerCopiedChat(chatId, newChatId);
		return newChatId;
	}

	/** Copy the selected history into an independent chat and continue there. */
	async branchChat(chatId: string, messageId: string, content: string, variantId?: string): Promise<string> {
		const source = this.chats.find(c => c.id === chatId);
		if (!source) throw new Error(`branchChat: no chat with id ${chatId}`);
		const messages = this.currentChatState?.chat.id === chatId
			? this.currentChatState.allMessages
			: await db.getMessagesByChat(chatId);
		const ordinal = findActivePath(messages, messageId).length;
		if (!ordinal) throw new Error('branchChat: message not found');
		const newChatId = await db.branchChat({ chatId, messageId, content, ...(variantId ? { variantId } : {}), title: this.copyTitle(source.title, 'branch', ordinal) });
		await this.registerCopiedChat(chatId, newChatId);
		await this.selectChat(newChatId);
		if (this.currentChatState?.chat.id === newChatId) {
			const personaId = [...this.currentChatState.activePath].reverse().find(m => m.role === 'user')?.personaId ?? null;
			chatCastStore.setPersonaForChat(newChatId, personaId);
		}
		return newChatId;
	}

	private async registerCopiedChat(chatId: string, newChatId: string): Promise<void> {
		const chat = await db.getChat(newChatId);
		if (!chat) throw new Error(`Copied chat ${newChatId} cannot be read back`);

		// A sync landing between the copy and this prepend would already have pulled the
		// new row in; adding it again puts two rows with one id into every keyed list.
		if (!this.chats.some((c) => c.id === chat.id)) this.chats = [chat, ...this.chats];
		chatCastStore.setForChat(chat.id, chat.characterId);
		// The copy's user turns carry the source's persona ids, but the cast index is only
		// built from a db sweep at load, so seed it here or the new row shows no face until
		// the next reload.
		chatCastStore.setPersonaForChat(chat.id, chatCastStore.personaForChat(chatId)?.libraryEntryId ?? null);
	}

	/** "<title> (copy)" or "<title> (branch at #N)", counting up when that name is taken: copying twice must
	 *  not leave two rows nothing can tell apart. Re-copying a copy re-uses the base
	 *  name instead of stacking "(copy) (copy)". */
	private copyTitle(title: string, kind: 'copy' | 'branch' = 'copy', ordinal?: number): string {
		const suffix = kind === 'branch' ? `branch at #${ordinal}` : 'copy';
		const base = title.replace(kind === 'branch'
			? /\s*\(branch(?: at #\d+)?(?: \d+)?\)$/
			: /\s*\(copy(?: \d+)?\)$/, '');
		const taken = new Set(this.chats.map((c) => c.title));
		let candidate = `${base} (${suffix})`;
		for (let n = 2; taken.has(candidate); n++) candidate = `${base} (${suffix} ${n})`;
		return candidate;
	}

	/**
	 * Reflect a character deletion in the in-memory chat state: the DB rows were
	 * already unbound (characterId → null), so mirror that here instead of leaving the
	 * store pointing at a gone entry until the next reload.
	 */
	unbindCharacterFromChats(chatIds: string[]): void {
		if (chatIds.length === 0) return;
		const idSet = new Set(chatIds);
		this.chats = this.chats.map((c) =>
			idSet.has(c.id) ? { ...c, characterId: null, characterVersionId: null } : c
		);
		if (this.currentChatState && idSet.has(this.currentChatState.chat.id)) {
			this.currentChatState = {
				...this.currentChatState,
				chat: { ...this.currentChatState.chat, characterId: null, characterVersionId: null }
			};
		}
		for (const id of chatIds) chatCastStore.setForChat(id, null);
	}

	/** Open the stream for `chatId`. `continuingMessageId` routes it into an existing
	 *  assistant bubble (the continue flow) instead of the streaming-indicator bubble;
	 *  `openingScene` says the tokens are a new beginning rather than the next turn. Named
	 *  options rather than positional flags: `startStream(id, null, true)` says nothing. */
	startStream(
		chatId: string,
		opts: { continuingMessageId?: string; replacingMessageId?: string; openingScene?: boolean } = {}
	): void {
		this.clearLiveElsewhereFor(chatId);
		this.streamPaint.cancel();
		streamPaintBudget.reset();
		this.stream = {
			chatId,
			startedAt: Date.now(),
			content: '',
			thinking: '',
			reasoningTiming: null,
			continuingMessageId: opts.continuingMessageId ?? null,
			replacingMessageId: opts.replacingMessageId ?? null,
			openingScene: opts.openingScene ?? false,
			retry: null
		};
		this.streamPreview = { ...this.stream };
	}

	/** The provider refused the start and the same request is being retried (null = over).
	 *  Rare and slow-moving, so it paints at once instead of riding the token pacing. */
	setStreamRetry(notice: LLMRetryNotice | null): void {
		if (!this.stream) return;
		this.stream.retry = notice && {
			service: notice.service, status: notice.status, attempt: notice.attempt, max: notice.max,
			until: Date.now() + notice.delayMs
		};
		this.streamPreview = { ...this.stream };
	}

	/** A retry went out: the generation timer counts that attempt, not the refused ones. */
	restartStreamTimer(runningMs: number): void {
		if (!this.stream) return;
		this.stream.startedAt = Date.now() - runningMs;
		this.streamPreview = { ...this.stream };
	}

	/** Close the stream. Every caller does this in a `finally`, after its own message is
	 *  committed, so a deferred sync reload reads a settled tree. */
	endStream(): void {
		const chatId = this.stream?.chatId;
		this.streamPaint.flush();
		this.stream = null;
		this.streamPreview = null;
		if (chatId) this.clearLiveElsewhereFor(chatId);
		if (this.missedSyncWhileStreaming) {
			this.missedSyncWhileStreaming = false;
			void this.syncReload();
		}
		// A failed local start can mean a genuinely remote reply won the server's
		// single-flight gate. Discover it with a NEW snapshot, never a cached local one.
		if (chatId && this.currentChatState?.chat.id === chatId) void this.refreshLiveElsewhere(chatId);
	}

	// Tokens land on the stream record itself, which already names its owner, so they
	// reach the chat that asked for them however far the reader has wandered.
	appendStreamingContent(content: string): void {
		if (!this.stream || !content) return;
		this.stream.reasoningTiming = trackReasoning(this.stream.reasoningTiming, 'content', Date.now());
		this.stream.content += content;
		this.queueStreamPaint();
	}

	appendStreamingThinking(thinking: string): void {
		if (!this.stream || !thinking) return;
		this.stream.reasoningTiming = trackReasoning(this.stream.reasoningTiming, 'thinking', Date.now());
		this.stream.thinking += thinking;
		this.queueStreamPaint();
	}

	private queueStreamPaint(): void {
		const owner = this.stream;
		this.streamPaint.queue(() => {
			if (owner && this.stream === owner) this.streamPreview = { ...owner };
		});
	}

	// ===== Chat feature state =====

	private featureStateQueues = new Map<string, Promise<void>>();

	private loadedChatRow(chatId: string): Chat | undefined {
		if (this.currentChatState?.chat.id === chatId) return this.currentChatState.chat;
		return this.chats.find((c) => c.id === chatId);
	}

	/** Normalized read of a chat's feature state. Reactive for the active
	 *  chat, where it reads off currentChatState, so a $derived over this re-runs when it
	 *  changes; falls back to the chat-list copy for a background chat, and to the
	 *  defaults when neither is loaded. */
	featureState(chatId: string): ChatFeatureState {
		return normalizeChatFeatureState(this.loadedChatRow(chatId)?.featureState ?? null);
	}

	/** Freshest feature state for `chatId`: in-memory when loaded, else a direct db read,
	 *  so a background writer never merges onto a stale snapshot. Only call from inside
	 *  queueFeatureStateWrite so concurrent writers stay serialized. */
	private async freshFeatureState(chatId: string): Promise<ChatFeatureState> {
		const loaded = this.loadedChatRow(chatId);
		if (loaded) return normalizeChatFeatureState(loaded.featureState);
		const chat = await db.getChat(chatId);
		return normalizeChatFeatureState(chat?.featureState ?? null);
	}

	/** Persist `next` and optimistically mirror it onto whichever of currentChatState /
	 *  the chat-list copy is loaded. */
	private async writeFeatureState(chatId: string, next: ChatFeatureState): Promise<void> {
		const raw = JSON.stringify(next);
		await db.updateChat({ id: chatId, featureState: raw });
		if (this.currentChatState?.chat.id === chatId) {
			this.currentChatState = {
				...this.currentChatState,
				chat: { ...this.currentChatState.chat, featureState: raw }
			};
		}
		this.chats = this.chats.map((c) => (c.id === chatId ? { ...c, featureState: raw } : c));
	}

	/** Runs `task` after every previously queued feature-state write for this chat
	 *  finishes, so read-merge-write cycles (updateChatFeatureState, pushSteeringHistory)
	 *  can't clobber each other. */
	private queueFeatureStateWrite(chatId: string, task: () => Promise<void>): Promise<void> {
		const prev = this.featureStateQueues.get(chatId) ?? Promise.resolve();
		const run = prev.then(task);
		// Keep the chain alive even when a write rejects, then re-throw to the caller.
		this.featureStateQueues.set(chatId, run.catch(() => undefined));
		return run;
	}

	/** Read-merge-write a partial patch onto a chat's feature state. */
	async updateChatFeatureState(chatId: string, patch: Partial<ChatFeatureState>): Promise<void> {
		return this.queueFeatureStateWrite(chatId, async () => {
			const current = await this.freshFeatureState(chatId);
			await this.writeFeatureState(chatId, { ...current, ...patch });
		});
	}

	/** Serialize the checkpoint with other feature writes and recheck it after waiting.
	 *  Merely navigating or acknowledging a reminder never changes chat recency. */
	async claimMemoryReminder(chatId: string, path: readonly SceneMessage[], count: ReminderCount,
		interval: number, isCurrent: () => boolean): Promise<boolean> {
		let claimed = false;
		await this.queueFeatureStateWrite(chatId, async () => {
			const current = await this.freshFeatureState(chatId);
			if (!isCurrent()) return;
			const next = nextMemoryReminder(chatId, path, count, interval, current.memoryReminder);
			if (!next) return;
			await this.writeFeatureState(chatId, { ...current, memoryReminder: next.progress });
			claimed = true;
		});
		return claimed;
	}

	/** Record the texts of one-shot steering notes that were just spent, newest last, so
	 *  the composer's Recent list can re-arm them. Called by generation code right after
	 *  `steeringStore.consumeOnce`. The notes themselves live in their own table
	 *  (src/lib/types/steering.ts); this is only the per-chat reuse list. No-op for an
	 *  empty list, so a turn with no one-shot never touches the row. */
	async pushSteeringHistory(chatId: string, texts: string[]): Promise<void> {
		if (texts.length === 0) return;
		return this.queueFeatureStateWrite(chatId, async () => {
			const current = await this.freshFeatureState(chatId);
			let history = current.steeringHistory;
			for (const text of texts) history = pushSteeringHistoryEntry(history, text);
			await this.writeFeatureState(chatId, { ...current, steeringHistory: history });
		});
	}

	/** Attach one lorebook to this chat, or take it off again. Read-modify-write inside the
	 *  queue, exactly like the steering history above: a toggle computed from the caller's own
	 *  copy of the list would drop the previous one whenever two presses land inside a single
	 *  round trip, which on a touch screen is most of them. */
	async toggleChatLorebook(chatId: string, bookId: string): Promise<void> {
		return this.queueFeatureStateWrite(chatId, async () => {
			const current = await this.freshFeatureState(chatId);
			const on = !current.lorebooks.includes(bookId);
			await this.writeFeatureState(chatId, withLorebookClaim(current, bookId, on));
		});
	}

	/** Leave a book this story inherits out of it, or let it back in. The only door to that
	 *  list, and it writes through `withLorebookMute` for the reason the attach above writes
	 *  through its twin: an id in both lists reads as attached and reaches no prompt. */
	async toggleChatLorebookMute(chatId: string, bookId: string): Promise<void> {
		return this.queueFeatureStateWrite(chatId, async () => {
			const current = await this.freshFeatureState(chatId);
			const on = !current.mutedLorebooks.includes(bookId);
			await this.writeFeatureState(chatId, withLorebookMute(current, bookId, on));
		});
	}

}

export const chatStore = new ChatStore();
