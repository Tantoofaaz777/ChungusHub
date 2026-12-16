/**
 * Client database service.
 *
 * Calls forward to the server's DatabaseService over the HTTP RPC bridge. The real
 * SQL (and the single source of truth) lives on the server; this is a thin, typed proxy,
 * so nothing above it knows where the data comes from. Boot can reuse one short-lived
 * settings snapshot; normal reads always reach the server.
 */
import type { Chat, ChatListStats, ChatMemoryFootprint, Message, MessagesDelta } from '#lib/types/chat.ts';
import type { ChatDraft } from '#shared/chat-draft.ts';
import type { CharacterVersion, LibraryEntry } from '#lib/types/library.ts';
import type { PersonaPortrait } from '#shared/persona-version.ts';
import type { CharacterAuthorsNote } from '../../../shared/character-authors-note';
import type { Lorebook } from '#lib/lorebook/types.ts';
import type { SteeringNote } from '#lib/types/steering.ts';
import type { ThreadsData, ThreadsRound, ThreadsFeed, SaveThreadsRound, ThreadsNotesPatch } from '#shared/threads/types.ts';
import type { MemoryScene, SaveMemoryScene } from '../../../shared/memory-scenes';
import type { SidePromptResult, SaveSidePromptResult } from '#shared/side-prompts.ts';
import type { ConversationPlacement, VariantSelection, VariantBookmark, VariantContent } from '../../../shared/conversation';
import type { RecoveredGeneration } from '../../../shared/recovered-generation';
import type { VertexConnectionStatus, VertexLocation, VertexServiceTier } from '../../../shared/vertex';
import { connectWs, dbRpc, onSync, onReconnect } from '#lib/services/transport.ts';
import { SettingsSnapshot } from '#lib/services/settings-snapshot.ts';
import { settingsSync } from './settings-sync';
import { EditorRpc } from './editor-rpc';

class DatabaseService {
	private settingsSnapshot = new SettingsSnapshot();
	private editorRpc = new EditorRpc((method, args) => dbRpc(method, args));

	/** Reuse one settings read while stores initialize in their existing dependency order.
	 * All later reads (including sync and prompt assembly) go straight to the server. */
	async withSettingsSnapshot<T>(task: () => Promise<T>): Promise<T> {
		const stopSync = onSync((scope) => {
			if (scope === 'settings') this.settingsSnapshot.invalidate();
		});
		const stopReconnect = onReconnect(() => this.settingsSnapshot.invalidate());
		try {
			return await this.settingsSnapshot.run(() => this.getAllSettings(), task);
		} finally {
			stopSync();
			stopReconnect();
		}
	}

	async initialize(): Promise<void> {
		// The schema is created and migrated server-side; here we just make sure the
		// live-sync socket is up before the app starts reading data.
		await connectWs();
	}

	private call<T>(method: string, ...args: unknown[]): Promise<T> {
		return this.editorRpc.call<T>(method, args);
	}

	// ===== CHATS =====
	getAllChats(): Promise<Chat[]> { return this.call('getAllChats'); }
	getChat(id: string): Promise<Chat | null> { return this.call('getChat', id); }
	insertChat(chat: Chat): Promise<void> { return this.call('insertChat', chat); }
	updateChat(chat: Partial<Chat> & { id: string }, options: { touchUpdatedAt?: boolean } = {}): Promise<void> {
		return this.call('updateChat', chat, options);
	}
	updateChatActiveLeaf(chatId: string, leafId: string | null, options: { touchUpdatedAt?: boolean } = {}): Promise<void> {
		return this.call('updateChatActiveLeaf', chatId, leafId, options);
	}
	touchChatActivity(chatId: string): Promise<void> { return this.call('touchChatActivity', chatId); }
	updateChatFavorite(chatId: string, isFavorite: boolean): Promise<void> {
		return this.call('updateChatFavorite', chatId, isFavorite);
	}
	/** Record what the character card handed this chat, so a later card edit can tell a chat
	 *  that is still only that opening from one holding a story (architecture/chat-sessions.md).
	 *  Write-only from here: nothing on the client reads it back, so it is not on `Chat`. */
	setChatSeededGreetings(chatId: string, greetings: string[]): Promise<void> {
		return this.call('setChatSeededGreetings', chatId, greetings);
	}
	/** Deep-copies the chat and its whole message forest server-side (one transaction);
	 *  memory comes along only when asked. Returns the new chat's id. */
	duplicateChat(options: { chatId: string; title: string; includeMemory: boolean }): Promise<string> {
		return this.call('duplicateChat', options);
	}
	branchChat(options: { chatId: string; messageId: string; title: string; content: string; variantId?: string }): Promise<string> {
		return this.call('branchChat', options);
	}
	/** Per-chat row data for the chats panel: one server-side pass, no message bodies. */
	getChatListStats(): Promise<Record<string, ChatListStats>> { return this.call('getChatListStats'); }
	/** chatId → a key shared by every chat with a byte-identical message tree. Only
	 *  chats that actually have a twin appear. */
	getChatContentGroups(): Promise<Record<string, string>> { return this.call('getChatContentGroups'); }
	/** Chats whose ACTIVE branch contains every term, with a snippet around the newest hit. */
	searchChatMessages(query: string): Promise<Record<string, { hits: number; snippet: string }>> {
		return this.call('searchChatMessages', query);
	}
	getChatMemoryFootprint(chatId: string): Promise<ChatMemoryFootprint> {
		return this.call('getChatMemoryFootprint', chatId);
	}
	deleteChat(chatId: string): Promise<void> { return this.call('deleteChat', chatId); }

	// ===== MESSAGES =====
	getConversationPlacement(chatId: string, operation: ConversationPlacement['operation']): Promise<ConversationPlacement | null> {
		return this.call('getConversationPlacement', chatId, operation);
	}
	selectMessageVariant(input: VariantSelection): Promise<MessagesDelta> { return this.call('selectMessageVariant', input); }
	setMessageVariantBookmarked(input: VariantBookmark): Promise<void> { return this.call('setMessageVariantBookmarked', input); }
	updateMessageVariantContent(input: VariantContent): Promise<void> { return this.call('updateMessageVariantContent', input); }
	deleteMessageVariant(input: VariantSelection): Promise<MessagesDelta> { return this.call('deleteMessageVariant', input); }
	appendConversationTurn(message: Message, context: ConversationPlacement, personaVersionId?: string | null): Promise<ConversationPlacement> {
		return personaVersionId === undefined
			? this.call('appendConversationTurn', message, context)
			: this.call('appendConversationTurn', message, context, personaVersionId);
	}
	seedConversationGreetings(chatId: string, greetings: string[]): Promise<string | null> { return this.call('seedConversationGreetings', chatId, greetings); }
	getRecoveredGenerations(chatId: string): Promise<RecoveredGeneration[]> { return this.call('getRecoveredGenerations', chatId); }
	discardRecoveredGeneration(chatId: string, id: string): Promise<void> { return this.call('discardRecoveredGeneration', chatId, id); }
	getMessagesByChat(chatId: string): Promise<Message[]> { return this.call('getMessagesByChat', chatId); }
	/** What changed after `sinceRev` (upserts + deleted ids), or the whole transcript when
	 *  `sinceRev` is null or unusable. Null when the chat is gone. The open chat's every
	 *  refresh rides this instead of `getMessagesByChat`, so an action costs the rows it
	 *  touched rather than the story. */
	getMessagesDelta(chatId: string, sinceRev: number | null): Promise<MessagesDelta | null> {
		return this.call('getMessagesDelta', chatId, sinceRev);
	}
	getMessageCounts(): Promise<Record<string, number>> { return this.call('getMessageCounts'); }
	getLastUserMessageTimes(): Promise<Record<string, number>> { return this.call('getLastUserMessageTimes'); }
	getLastPersonaByChat(): Promise<Record<string, string>> { return this.call('getLastPersonaByChat'); }
	getMessage(id: string): Promise<Message | null> { return this.call('getMessage', id); }
	insertMessage(message: Message, personaVersionId?: string | null): Promise<void> {
		return personaVersionId === undefined ? this.call('insertMessage', message) : this.call('insertMessage', message, personaVersionId);
	}
	/** `minor: true` records the touch without advancing `edited_at`, so the summary covering
	 *  this turn survives it (architecture/memory.md). */
	setMessageExcludedFromPrompt(messageId: string, excluded: boolean, sinceRev: number | null = null, expected?: import('#shared/conversation.ts').VariantSelection): Promise<MessagesDelta> {
		return this.call('setMessageExcludedFromPrompt', messageId, excluded, sinceRev, expected);
	}
	setMessageBookmarked(messageId: string, bookmarked: boolean, sinceRev: number | null = null): Promise<MessagesDelta> {
		return this.call('setMessageBookmarked', messageId, bookmarked, sinceRev);
	}
	updateMessageContent(messageId: string, content: string, opts?: { minor?: boolean }): Promise<void> {
		return this.call('updateMessageContent', messageId, content, opts);
	}
	/** Continuation write: joined content + accumulated stats, edited_at untouched. Carries no
	 *  `firstTokenMs`: the turn started speaking on the run that created it, so a continuation
	 *  must never rewrite that stamp. */
	validateMessageContinuation(expected: import('#shared/conversation.ts').ContinuationContext): Promise<void> {
		return this.call('validateMessageContinuation', expected);
	}
	applyMessageContinuation(
		messageId: string,
		patch: {
			content: string;
			thinking: string | null;
			tokensPrompt: number | null;
			tokensCompletion: number | null;
			finishReason: string | null;
			generationMs: number | null;
			reasoningMs: number | null;
		},
		expected?: import('#shared/conversation.ts').ContinuationContext
	): Promise<void> {
		return this.call('applyMessageContinuation', messageId, patch, expected);
	}
	setChatUserPersona(chatId: string, personaId: string | null): Promise<void> {
		return this.call('setChatUserPersona', chatId, personaId);
	}
	deleteMessageOnly(messageId: string): Promise<void> { return this.call('deleteMessageOnly', messageId); }
	deleteMessageAndDescendants(messageId: string): Promise<void> { return this.call('deleteMessageAndDescendants', messageId); }
	deleteDescendants(messageId: string): Promise<void> { return this.call('deleteDescendants', messageId); }
	getNextSiblingIndex(chatId: string, parentId: string | null): Promise<number> { return this.call('getNextSiblingIndex', chatId, parentId); }

	// ===== SETTINGS =====
	getAllSettings(): Promise<Record<string, string>> { return this.call('getAllSettings'); }
	getSetting(key: string): Promise<string | null> {
		return settingsSync.read(key, () => this.settingsSnapshot.read(key, () => this.call('getSetting', key)));
	}
	setSetting(key: string, value: string): Promise<void> {
		this.settingsSnapshot.invalidate(key);
		return settingsSync.write(key, () => this.call<void>('setSetting', key, value).finally(() => this.settingsSnapshot.invalidate(key)));
	}
	deleteSetting(key: string): Promise<void> {
		this.settingsSnapshot.invalidate(key);
		return settingsSync.write(key, () => this.call<void>('deleteSetting', key).finally(() => this.settingsSnapshot.invalidate(key)));
	}

	// ===== CHAT DRAFTS =====
	getChatDraft(chatId: string): Promise<ChatDraft | null> {
		return this.call('getChatDraft', chatId);
	}
	upsertChatDraft(chatId: string, content: string): Promise<ChatDraft> {
		return this.call('upsertChatDraft', chatId, content);
	}
	deleteChatDraft(chatId: string, expectedRevision: string | null): Promise<ChatDraft | null> { return this.call('deleteChatDraft', chatId, expectedRevision); }

	// ===== INPUT HISTORY =====
	getInputHistory(limit: number): Promise<{ id: number; chatId: string | null; content: string }[]> {
		return this.call('getInputHistory', limit);
	}
	addInputHistory(chatId: string | null, content: string, cap: number): Promise<void> {
		return this.call('addInputHistory', chatId, content, cap);
	}
	clearInputHistory(): Promise<void> { return this.call('clearInputHistory'); }

	// ===== CONNECTION CREDENTIALS =====
	getConnectionCredentials(connectionId: string): Promise<{ provider: string; apiKey: string; baseUrl: string | null } | null> {
		return this.call('getConnectionCredentials', connectionId);
	}
	setConnectionCredentials(connectionId: string, provider: string, apiKey: string, baseUrl?: string): Promise<void> {
		return this.call('setConnectionCredentials', connectionId, provider, apiKey, baseUrl);
	}

	getVertexConnection(connectionId: string): Promise<VertexConnectionStatus> {
		return this.call('getVertexConnection', connectionId);
	}

	setVertexConnection(connectionId: string, update: { location?: VertexLocation; serviceTier?: VertexServiceTier; serviceAccountJson?: string }): Promise<VertexConnectionStatus> {
		return this.call('setVertexConnection', connectionId, update);
	}
	deleteConnectionCredentials(connectionId: string): Promise<void> { return this.call('deleteConnectionCredentials', connectionId); }
	copyConnectionCredentials(fromConnectionId: string, toConnectionId: string): Promise<void> {
		return this.call('copyConnectionCredentials', fromConnectionId, toConnectionId);
	}

	// ===== CHARACTER LIBRARY =====
	getAllLibraryEntries(): Promise<LibraryEntry[]> { return this.call('getAllLibraryEntries'); }
	getLibraryEntry(id: string): Promise<LibraryEntry | null> { return this.call('getLibraryEntry', id); }
	insertLibraryEntry(entry: LibraryEntry): Promise<void> { return this.call('insertLibraryEntry', entry); }
	/** Resolves with the ids of the chats whose seeded greetings the save refreshed (see
	 *  server/db.ts refreshSeededGreetings). The server announces those itself, on the
	 *  `messages` scope and to every device, so nothing here has to act on the list. */
	updateLibraryEntry(entry: LibraryEntry): Promise<string[]> { return this.call('updateLibraryEntry', entry); }
	updateCharacterAuthorsNote(id: string, note: CharacterAuthorsNote, versionId: string | null = null): Promise<CharacterAuthorsNote> {
		return this.call('updateCharacterAuthorsNote', id, note, versionId);
	}
	updateLibraryEntryFavorite(id: string, isFavorite: boolean): Promise<void> {
		return this.call('updateLibraryEntryFavorite', id, isFavorite);
	}
	/** Refuses the last persona outright, and returns the persona that took over when the
	 *  deleted one was active (null otherwise). The server announces that move on the
	 *  `settings` scope, so nothing here has to act on the id. */
	deleteLibraryEntry(id: string): Promise<string | null> { return this.call('deleteLibraryEntry', id); }

	// ===== CHARACTER VERSIONS =====
	getAllCharacterVersions(): Promise<CharacterVersion[]> { return this.call('getAllCharacterVersions'); }
	getCharacterVersionsByEntry(entryId: string): Promise<CharacterVersion[]> { return this.call('getCharacterVersionsByEntry', entryId); }
	forkCharacterVersion(entryId: string, name: string, expectedActive: string | null): Promise<CharacterVersion[]> {
		return this.call('forkCharacterVersion', entryId, name, expectedActive);
	}
	forkPersonaVersion(entryId: string, name: string, expectedActive: string | null): Promise<CharacterVersion[]> {
		return this.call('forkPersonaVersion', entryId, name, expectedActive);
	}
	setPersonaVersionPortrait(entryId: string, versionId: string, portrait: PersonaPortrait | null, expectedImageUrl?: string | null): Promise<CharacterVersion> {
		return expectedImageUrl === undefined
			? this.call('setPersonaVersionPortrait', entryId, versionId, portrait)
			: this.call('setPersonaVersionPortrait', entryId, versionId, portrait, expectedImageUrl);
	}
	getCharacterVersion(id: string): Promise<CharacterVersion | null> { return this.call('getCharacterVersion', id); }
	insertCharacterVersion(version: CharacterVersion): Promise<void> { return this.call('insertCharacterVersion', version); }
	renameCharacterVersion(id: string, name: string): Promise<void> { return this.call('renameCharacterVersion', id, name); }
	deleteCharacterVersion(id: string): Promise<void> { return this.call('deleteCharacterVersion', id); }
	pinUnpinnedChatsToVersion(entryId: string, versionId: string): Promise<void> {
		return this.call('pinUnpinnedChatsToVersion', entryId, versionId);
	}

	// ===== LOREBOOKS =====
	getAllLorebooks(): Promise<Lorebook[]> { return this.call('getAllLorebooks'); }
	getLorebook(id: string): Promise<Lorebook | null> { return this.call('getLorebook', id); }
	insertLorebook(book: Lorebook): Promise<void> { return this.call('insertLorebook', book); }
	updateLorebook(book: Lorebook): Promise<void> { return this.call('updateLorebook', book); }
	deleteLorebook(id: string): Promise<void> { return this.call('deleteLorebook', id); }

	// ===== STEERING NOTES =====
	getAllSteeringNotes(): Promise<SteeringNote[]> { return this.call('getAllSteeringNotes'); }
	insertSteeringNote(note: SteeringNote): Promise<void> { return this.call('insertSteeringNote', note); }
	updateSteeringNote(note: SteeringNote): Promise<void> { return this.call('updateSteeringNote', note); }
	deleteSteeringNote(id: string): Promise<void> { return this.call('deleteSteeringNote', id); }
	consumeSteeringNotes(ids: string[]): Promise<string[]> { return this.call('consumeSteeringNotes', ids); }
	reorderSteeringNotes(ids: string[]): Promise<string[]> { return this.call('reorderSteeringNotes', ids); }

	// ===== THREADS & MANUAL MEMORY =====
	getThreadsData(chatId: string): Promise<ThreadsData> { return this.call('getThreadsData', chatId); }
	updateThreadsNotes(chatId: string, patch: ThreadsNotesPatch): Promise<void> { return this.call('updateThreadsNotes', chatId, patch); }
	saveThreadsRound(input: SaveThreadsRound): Promise<ThreadsRound> { return this.call('saveThreadsRound', input); }
	saveThreadsSummary(chatId: string, id: string, summary: string): Promise<ThreadsRound> { return this.call('saveThreadsSummary', chatId, id, summary); }
	updateThreadsSummary(chatId: string, id: string, expectedSummary: string, summary: string): Promise<ThreadsRound> {
		return this.call('updateThreadsSummary', chatId, id, expectedSummary, summary);
	}
	addThreadsVersion(chatId: string, id: string, revision: number, versionId: string, feed: ThreadsFeed): Promise<ThreadsRound> { return this.call('addThreadsVersion', chatId, id, revision, versionId, feed); }
	setThreadsVersion(chatId: string, id: string, revision: number, versionId: string): Promise<ThreadsRound> { return this.call('setThreadsVersion', chatId, id, revision, versionId); }
	resetThreadsContinuity(chatId: string, expected: { id: string; revision: number }[]): Promise<void> { return this.call('resetThreadsContinuity', chatId, expected); }
	deleteThreadsRound(chatId: string, id: string, revision: number): Promise<void> { return this.call('deleteThreadsRound', chatId, id, revision); }
	getMemoryScenes(chatId: string): Promise<MemoryScene[]> { return this.call('getMemoryScenes', chatId); }
	saveMemoryScene(input: SaveMemoryScene): Promise<MemoryScene> { return this.call('saveMemoryScene', input); }
	deleteMemoryScene(chatId: string, id: string, expectedRevision: number): Promise<void> { return this.call('deleteMemoryScene', chatId, id, expectedRevision); }
	getSidePromptResults(chatId: string): Promise<SidePromptResult[]> { return this.call('getSidePromptResults', chatId); }
	saveSidePromptResult(input: SaveSidePromptResult): Promise<void> { return this.call('saveSidePromptResult', input); }
	deleteSidePromptResult(chatId: string, id: string): Promise<void> { return this.call('deleteSidePromptResult', chatId, id); }
}

export const db = new DatabaseService();
