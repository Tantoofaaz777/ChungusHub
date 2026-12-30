import type { Message, MessageAttachment, EditAction, DeleteAction, RegenerateAction } from '#lib/types/chat.ts';
import type { ConversationPlacement } from '#shared/conversation.ts';
import type { LLMMessage } from '#lib/types/llm.ts';
import { db } from '#lib/services/database.ts';
import { chatStore } from './chat.svelte';
import { toastStore } from './toast.svelte';
import { llmService } from '#lib/services/llm/provider.ts';
import { findActivePath, findDeepestLeafFromNode } from '#lib/utils/message-tree.ts';
import { buildPromptMessages, type BuiltPrompt, type PromptBuildContext } from '#lib/utils/prompt-builder.ts';
import { promptHoldStore } from './promptHold.svelte';
import type { HoldGate } from '#lib/config/prompt-hold.ts';
import { joinContinuation } from '#lib/utils/continuation.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import { chatPersonaEntry, chatPersonaVersionClaim } from '#lib/utils/chat-setup.ts';
import { chatCastStore } from './chatCast.svelte';
import { applyContextIfs, resolveMacroValues, substitute } from '#lib/macros.ts';
import { buildLiveMacroContext } from '#lib/utils/live-macro-context.ts';
import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
import { steeringStore } from './steering.svelte';
import { countMessages, tokenCalibration, withTokenizers } from '#lib/tokenizer/index.ts';
import { resolveScenes, type MemoryScene } from '../../../shared/memory-scenes';

/**
 * The texts of the one-shot notes the commit REALLY spent, for the chat's reuse list.
 *
 * The request names what rode the prompt; the commit answers with what it actually deleted,
 * and the two differ when a note was edited to permanent or deleted while the model was
 * writing. Listing such a note as spent would show it under Recent while it is still armed
 * and about to inject again.
 */
function spentSteeringTexts(
	rode: { id: string; text: string }[],
	result: { spentSteeringIds: string[] }
): string[] {
	const spent = new Set(result.spentSteeringIds);
	return rode.filter((note) => spent.has(note.id)).map((note) => note.text);
}

class MessageStore {
	private async recordCalibration(model: string, messages: LLMMessage[], actual: number): Promise<void> {
		try {
			const estimate = await withTokenizers(() => countMessages(messages, model));
			tokenCalibration.record(model, estimate, actual);
		} catch (error) {
			// A missing vocabulary must never keep an already committed reply off screen.
			console.warn('Could not calibrate token estimate:', error);
		}
	}
	abortController = $state<AbortController | null>(null);
	private isProcessing = $state(false);
	/** The request has captured its prompt/placement and can finish away from this view. */
	private generationDispatched = $state(false);
	get busy(): boolean { return this.isProcessing || this.isStreaming; }

	/** A generation is in flight ANYWHERE, not merely in the chat on screen: walking into
	 *  another chat must not read as idle and let a second generation start beside the
	 *  first, since both would share the one abort controller below. A reply this page did
	 *  not start counts too, and has to: it will be committed into the open chat's rows, so
	 *  an edit, a delete or a retry run beside it forks the lineage it is about to attach to
	 *  and the reply that was paid for is refused at commit time. */
	isStreaming = $derived(chatStore.stream !== null || chatStore.visibleLiveElsewhere !== null);

	/** True (with a toast) while a generation or another tree mutation is in flight.
	 *  Edits, deletes, branching and branch navigation must wait: running them mid-stream
	 *  can fork the lineage the streaming turn is about to attach to, delete its parent,
	 *  or start a second concurrent generation over the same streaming state. Public so UI
	 *  surfaces can ask BEFORE tearing down their own state (e.g. closing an editor whose
	 *  draft would otherwise be lost to a rejected call). */
	warnIfBusy(): boolean {
		// A held request is busy too (its turn is one press away from existing), but saying
		// "still generating" about a prompt that has not left the browser sends the reader
		// looking for a Stop button that is not the answer.
		if (promptHoldStore.holding) {
			toastStore.warning('A prompt is waiting for your review. Send it or cancel it first.');
			return true;
		}
		if (this.isProcessing || this.isStreaming) {
			toastStore.warning('A reply is still generating. Wait for it, or stop it first.');
			return true;
		}
		return false;
	}

	/** Home changes only the view. Keep preparation/review and mutation guards, but let
	 *  an already dispatched request finish in its captured chat. */
	warnIfNavigationBusy(): boolean {
		if (!promptHoldStore.holding && (this.generationDispatched || (!this.isProcessing && this.isStreaming))) return false;
		return this.warnIfBusy();
	}

	private warnIfPersonaPending(): boolean {
		if (!chatStore.personaSelectionChatId && !chatStore.openingChatId) return false;
		toastStore.warning('Choose a persona for this conversation first.');
		return true;
	}

	/**
	 * Send a draft as a user turn, with optional reply generation. With generation enabled,
	 * an empty composer can also send an assistant-only request using steering.
	 *
	 * `onCommit` releases the draft only after its turn is persisted. Prompt cancellation,
	 * context conflicts and failed writes keep both text and attachments in the composer.
	 */
	async sendMessage(content: string, attachments?: MessageAttachment[], onCommit?: () => void,
		{ generateReply = true }: { generateReply?: boolean } = {}): Promise<void> {
		if (this.warnIfPersonaPending()) return;
		if (this.isProcessing) return;
		this.isProcessing = true;

		try {
			const state = chatStore.currentChatState;
			if (!state) throw new Error('No active chat');

			if (!content.trim() && !attachments?.length) {
				if (!generateReply) return;
				const parentId = state.chat.activeLeafId;
				const placement = state.chat.conversationVersion === 2
					? await db.getConversationPlacement(state.chat.id, 'append') : undefined;
				const path = parentId ? findActivePath(await chatStore.freshMessages(state.chat.id), parentId) : [];
				const prompt = await this.prepare('send', {
					chatId: state.chat.id, chatMessages: path, requireSteering: true, lorebookTrigger: 'normal'
				});
				if (!prompt || chatStore.activeChatId !== state.chat.id) return;
				const messageId = await this.generateResponse(state.chat.id, parentId, prompt, {
					expectedLeafId: parentId, conversationPlacement: placement ?? undefined
				});
				if (messageId) onCommit?.();
				return;
			}

			// The turn is BUILT here and inserted further down, after the hold releases: a
			// review the reader cancels has to leave the chat exactly as they found it, and a
			// row written first would already be in the tree. The same object rides the prompt
			// and the insert, so what was reviewed and what is stored cannot be two turns.
			const draftTurn = this.buildMessageRow({
				chatId: state.chat.id,
				parentId: state.chat.activeLeafId,
				role: 'user',
				content,
				attachments: attachments?.length ? attachments : null
			});
			const personaVersionId = chatPersonaVersionClaim(state.chat);

			const appendContext = state.chat.conversationVersion === 2 ? await db.getConversationPlacement(state.chat.id, 'append') : null;
			let prompt: BuiltPrompt | null = null;
			if (generateReply) {
				const messages = await chatStore.freshMessages(state.chat.id);
				const path = state.chat.activeLeafId ? findActivePath(messages, state.chat.activeLeafId) : [];
				prompt = await this.prepare('send', {
					chatId: state.chat.id,
					chatMessages: [...path, draftTurn],
					lorebookTrigger: 'normal'
				});
				if (!prompt) return;
			}

			// The active leaf usually has no children, but after a cancelled "alternate"
			// regenerate it can, so never collide with an existing sibling index. Claimed at
			// the insert rather than at the build: a review left open must not reserve a slot.
			const userMessage: Message = {
				...draftTurn,
				siblingIndex: await db.getNextSiblingIndex(state.chat.id, state.chat.activeLeafId)
			};
			const responseContext = appendContext ? await db.appendConversationTurn(userMessage, appendContext, personaVersionId) : undefined;
			if (!appendContext) await this.persistMessageRow(userMessage, personaVersionId);
			onCommit?.();

			// Modern append updates pointers atomically. Only legacy fixtures need this repair.
			if (!appendContext && !state.chat.rootMessageId) {
				await db.updateChat(
					{
						id: state.chat.id,
						rootMessageId: userMessage.id,
						activeLeafId: userMessage.id
					},
					{ touchUpdatedAt: true }
				);
			} else if (!appendContext) {
				await db.updateChatActiveLeaf(state.chat.id, userMessage.id, { touchUpdatedAt: true });
			}

			await chatStore.refreshChat(state.chat.id);

			if (prompt) await this.generateResponse(state.chat.id, userMessage.id, prompt,
				responseContext ? { expectedLeafId: userMessage.id, conversationPlacement: responseContext } : undefined);
		} catch (error) {
			if (error instanceof Error && error.name !== 'AbortError') {
				toastStore.failed(generateReply ? 'generate the reply' : 'send the message', error);
			}
		} finally {
			this.isProcessing = false;
		}
	}

	/** Generate an assistant reply under `parentId` from a prompt `prepare` has already built
	 *  and cleared, so nothing here has to ask whether it may run. Resolves to the new
	 *  message's id, or to null when nothing was streamed to keep (no message is created). A
	 *  stop mid-stream still persists what streamed, so it returns an id like any other
	 *  reply. Other failures throw. */
	async generateResponse(chatId: string, parentId: string | null, prompt: BuiltPrompt,
		placement?: { expectedLeafId: string | null; replaceMessageIds?: string[]; replacingMessageId?: string; conversationPlacement?: ConversationPlacement }): Promise<string | null> {
		const { messages, target: callTarget, lorebook, oneShotSteering } = prompt;
		this.abortController = new AbortController();
		chatStore.startStream(chatId, { replacingMessageId: placement?.replacingMessageId });

		try {
			// The turn is written by the SERVER, from this placement, the moment the model
			// stops: the generation outlives this page, and a phone whose tab is discarded
			// mid-reply would otherwise have nowhere to put the answer it paid for. The leaf
			// is named as it stands now, so a commit that lands after the reader walked to
			// another branch leaves them where they are (architecture/chat-sessions.md).
			this.generationDispatched = true;
			const conversationPlacement = placement?.conversationPlacement ?? (chatStore.currentChatState?.chat.conversationVersion === 2
				? await db.getConversationPlacement(chatId, placement?.replacingMessageId
					? placement.replaceMessageIds ? 'replace_variants' : 'add_variant' : 'append') : undefined);
			const result = await llmService.complete(callTarget, {
				messages,
				source: 'chat',
				onToken: (token) => {
					chatStore.appendStreamingContent(token);
				},
				onThinkingToken: (token) => {
					chatStore.appendStreamingThinking(token);
				},
				onRetry: (notice) => chatStore.setStreamRetry(notice),
				onRetryAttempt: (runningMs) => chatStore.restartStreamTimer(runningMs),
				signal: this.abortController.signal,
				commit: {
					...(conversationPlacement ? { placement: conversationPlacement } : {}),
					chatId,
					parentId,
					expectedLeafId: placement ? placement.expectedLeafId : parentId,
					replaceMessageIds: placement?.replaceMessageIds,
					claimsRoot: parentId === null,
					lorebook,
					spendSteeringIds: oneShotSteering.map((note) => note.id),
					responseRules: prompt.responseRules
				}
			});

			// A stop mid-stream comes back as a normal result carrying everything that
			// streamed before it, and that text is persisted as the turn like any other
			// reply. The user watched it arrive and stopped because they had enough.
			// Only a stop before the first token has nothing to keep, which the commit
			// refuses on the same rule and reports back as no row at all.
			if (!result.committedMessageId) return null;

			// Teach the per-model token calibration from the provider's real prompt_tokens.
			await this.recordCalibration(result.model, messages, result.usage.promptTokens);

			await chatStore.refreshChat(chatId);

			// The notes themselves were spent inside the commit, so nothing here can leave
			// guidance armed to apply itself twice. What is left is the chat's own reuse
			// list, which is per-chat state the server deliberately does not author.
			await chatStore.pushSteeringHistory(chatId, spentSteeringTexts(oneShotSteering, result));
			return result.committedMessageId;
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				// A stop the server never answered (dead socket, or it aborted before the
				// stream opened): nothing streamed, nothing to keep.
				return null;
			}
			// The turn is the server's to write, so a break on this side says nothing about
			// whether one landed: a generation that finished before the connection was lost
			// is already in the chat. Re-read before surfacing the failure, or the reply sits
			// there unseen until something else happens to refresh.
			await this.refreshAfterFailure(chatId);
			throw error;
		} finally {
			this.generationDispatched = false;
			chatStore.endStream();
			this.abortController = null;
		}
	}

	async setExcludedFromPrompt(messageId: string, excluded: boolean): Promise<void> {
		if (this.warnIfBusy()) return;
		const chatId = chatStore.activeChatId;
		if (!chatId) return;
		this.isProcessing = true;
		try {
			await chatStore.setMessageExcludedFromPrompt(chatId, messageId, excluded);
		} catch (error) {
			toastStore.failed('change message visibility in the prompt', error);
			await chatStore.refreshChat(chatId);
		} finally {
			this.isProcessing = false;
		}
	}


	/** Bookmarking is harmless during generation and does not change model context. */
	async setBookmarked(messageId: string, bookmarked: boolean): Promise<void> {
		const chatId = chatStore.activeChatId;
		if (!chatId) return;
		try {
			const turn = chatStore.currentChatState?.allMessages.find(message => message.id === messageId);
			if (turn?.selectedVariantId && turn.revision !== undefined) await this.setVersionBookmarked(messageId, turn.selectedVariantId, bookmarked, turn.revision);
			else await chatStore.setMessageBookmarked(chatId, messageId, bookmarked);
		}
		catch (error) { toastStore.failed('change message bookmark', error); }
	}

	async setVersionBookmarked(messageId: string, variantId: string, bookmarked: boolean, expectedRevision: number): Promise<void> {
		const chatId = chatStore.activeChatId;
		if (!chatId) throw new Error('No active chat');
		await db.setMessageVariantBookmarked({ chatId, messageId, variantId, bookmarked, expectedRevision });
		await chatStore.refreshChat(chatId);
	}

	async editMessage(
		messageId: string,
		newContent: string,
		action: EditAction,
		opts: { minor?: boolean; variantId?: string; expectedRevision?: number } = {}
	): Promise<boolean> {
		if (this.warnIfBusy()) return false;
		const state = chatStore.currentChatState;
		if (!state) throw new Error('No active chat');

		// Resolve against the whole tree so legacy off-path ids remain valid. `save_only`
		// leaves the active leaf alone; `create_branch` copies the history into a new chat.
		const message = state.allMessages.find((m) => m.id === messageId);
		if (!message) throw new Error('Message not found');

		this.isProcessing = true;
		try {
			switch (action) {
				case 'save_only':
					if (message.selectedVariantId) await db.updateMessageVariantContent({ chatId: state.chat.id, messageId,
						variantId: opts.variantId ?? message.selectedVariantId, expectedRevision: opts.expectedRevision ?? message.revision!, content: newContent, minor: opts.minor });
					else await db.updateMessageContent(messageId, newContent, { minor: opts.minor });
					await db.touchChatActivity(state.chat.id);
					break;

				case 'create_branch': {
					await chatStore.branchChat(state.chat.id, messageId, newContent, opts.variantId ?? message.selectedVariantId);
					return true;
				}
			}

			await chatStore.refreshCurrentChat();
			return true;
		} catch (error) {
			if (error instanceof Error && error.name !== 'AbortError') {
				toastStore.failed('save the edit', error);
			}
			await chatStore.refreshCurrentChat();
			return false;
		} finally {
			this.isProcessing = false;
		}
	}

	async deleteMessage(messageId: string, action: DeleteAction): Promise<void> {
		if (this.warnIfBusy()) return;
		const state = chatStore.currentChatState;
		if (!state) throw new Error('No active chat');

		this.isProcessing = true;
		try {
			// Read the row, its ancestry and the selected leaf from the same server moment.
			// Another device may have spliced its parent or selected another swipe since paint.
			const { chat, messages: allMessages } = await chatStore.freshSnapshot(state.chat.id);
			const message = allMessages.find((m) => m.id === messageId);
			if (!message) {
				await chatStore.refreshChat(state.chat.id);
				return;
			}
			if (chat.conversationVersion === 2) {
				try {
					if (action === 'this_only') await db.deleteMessageOnly(messageId);
					else await db.deleteMessageAndDescendants(messageId);
					await db.touchChatActivity(state.chat.id);
				} finally {
					// The server repairs the sequence and pointers in its delete transaction.
					// A later remote append owns the endpoint; never restore our old snapshot.
					await chatStore.refreshChat(state.chat.id);
				}
				return;
			}
			if (action === 'this_only') {
				// Splice: only this row goes; its children re-parent to its parent and every
				// subtree below survives.
				const children = allMessages
					.filter((m) => m.parentId === messageId)
					.sort((a, b) => a.siblingIndex - b.siblingIndex);
				const isActiveLeaf = chat.activeLeafId === messageId;

				// Re-parent children to this message's parent, then delete just this message
				await db.deleteMessageOnly(messageId);
				const after = await chatStore.freshMessages(state.chat.id);

				// If we deleted the root, update to new root (first surviving parentless row)
				if (chat.rootMessageId === messageId) {
					const newRoot = after
						.filter((m) => m.parentId === null)
						.sort((a, b) => a.siblingIndex - b.siblingIndex)[0];
					await db.updateChat({
						id: state.chat.id,
						rootMessageId: newRoot?.id ?? null
					});
				}

				// The view needs re-homing ONLY when the deleted turn was the leaf itself. A
				// mid-path splice leaves the leaf alive (the path simply re-forms around the
				// removed turn) and an off-path prune never touches the view, so in both
				// cases the user stays exactly where they were reading.
				let newLeafId = chat.activeLeafId;
				if (isActiveLeaf) {
					// Land on the nearest sibling branch, preferring a same-role variant when
					// one exists (continuity) and taking any fork otherwise; else follow the
					// re-parented children, else fall back to the parent.
					const pool = allMessages
						.filter((m) => m.parentId === message.parentId && m.id !== messageId)
						.sort((a, b) => a.siblingIndex - b.siblingIndex);
					const sameRole = pool.filter((m) => m.role === message.role);
					const candidates = sameRole.length > 0 ? sameRole : pool;
					if (candidates.length > 0) {
						const deletedIndex = message.siblingIndex ?? 0;
						const nextSibling = candidates.find((s) => s.siblingIndex > deletedIndex);
						const prevSibling = [...candidates].reverse().find((s) => s.siblingIndex < deletedIndex);
						const targetSibling = nextSibling ?? prevSibling ?? candidates[0];
						newLeafId = findDeepestLeafFromNode(after, targetSibling.id);
					} else if (children.length > 0) {
						newLeafId = findDeepestLeafFromNode(after, children[0].id);
					} else {
						newLeafId = message.parentId;
					}
					await db.updateChatActiveLeaf(state.chat.id, newLeafId, { touchUpdatedAt: true });
				} else {
					await db.touchChatActivity(state.chat.id);
				}

				// Splice honesty: re-parented children that ended up off the viewed path are
				// easy to mistake for deleted, so say where they went instead of going silent.
				if (children.length > 0) {
					const onPath = newLeafId ? new Set(findActivePath(after, newLeafId).map((m) => m.id)) : new Set<string>();
					if (!children.some((c) => onPath.has(c.id))) {
						toastStore.info(
							children.length === 1
								? 'The reply below was kept. It now follows the previous turn as its own branch, reachable by swiping there.'
								: 'The replies below were kept. They now follow the previous turn as their own branches, reachable by swiping there.'
						);
					}
				}
			} else {
				// Delete message and all descendants
				const parentId = message.parentId;

				// Remaining sibling branches before deletion: prefer a same-role variant
				// for continuity, else any fork (all branches are navigable now).
				const pool = allMessages
					.filter((m) => m.parentId === parentId && m.id !== messageId)
					.sort((a, b) => a.siblingIndex - b.siblingIndex);
				const sameRole = pool.filter((m) => m.role === message.role);
				const siblings = sameRole.length > 0 ? sameRole : pool;

				// Only re-home the active leaf if the branch we're deleting is the one we're viewing.
				// An off-path prune leaves the current view untouched.
				const isInActivePath = chat.activeLeafId
					? findActivePath(allMessages, chat.activeLeafId).some((m) => m.id === messageId)
					: false;

				// The confirm dialog already stated the blast radius. This is final: rows
				// and their attachment files go together.
				await db.deleteMessageAndDescendants(messageId);

				if (isInActivePath) {
					// Navigate to a remaining sibling if one exists, otherwise go to parent
					let newLeafId: string | null;
					if (siblings.length > 0) {
						// Find the sibling closest to the deleted one's position
						const deletedIndex = message.siblingIndex ?? 0;
						const nextSibling = siblings.find((s) => s.siblingIndex > deletedIndex);
						const prevSibling = [...siblings].reverse().find((s) => s.siblingIndex < deletedIndex);
						const targetSibling = nextSibling ?? prevSibling ?? siblings[0];

						const messagesAfterDelete = await chatStore.freshMessages(state.chat.id);
						newLeafId = findDeepestLeafFromNode(messagesAfterDelete, targetSibling.id);

						// Verify the sibling still exists
						if (!messagesAfterDelete.some((m) => m.id === targetSibling.id)) {
							newLeafId = parentId;
						}
					} else {
						newLeafId = parentId;
					}

					await db.updateChatActiveLeaf(state.chat.id, newLeafId, { touchUpdatedAt: true });
				} else {
					// Off-path prune: keep the active leaf where it is, just bump activity.
					await db.touchChatActivity(state.chat.id);
				}

				// If we deleted the root, find a surviving root sibling
				if (chat.rootMessageId === messageId) {
					const remaining = await chatStore.freshMessages(state.chat.id);
					const newRoot = remaining
						.filter((m) => m.parentId === null)
						.sort((a, b) => a.siblingIndex - b.siblingIndex)[0];
					await db.updateChat({
						id: state.chat.id,
						rootMessageId: newRoot?.id ?? null
					});
				}
			}

			// A canon marker inside the removed subtree would dangle silently, so retreat it.
			await this.repairCanon(state.chat.id, allMessages);
			await chatStore.refreshCurrentChat();
		} finally {
			this.isProcessing = false;
		}
	}

	/**
	 * After a structural delete, a canonLeafId pointing at a removed message would dangle
	 * forever. Preserve legacy metadata by retreating it to its
	 * nearest surviving ancestor (the canonical prefix that still exists) or clear it.
	 */
	private async repairCanon(chatId: string, preMessages: Message[]): Promise<void> {
		const chat = await db.getChat(chatId);
		if (!chat?.canonLeafId) return;
		const post = await chatStore.freshMessages(chatId);
		const alive = new Set(post.map((m) => m.id));
		if (alive.has(chat.canonLeafId)) return;
		const byId = new Map(preMessages.map((m) => [m.id, m]));
		let cur = byId.get(chat.canonLeafId)?.parentId ?? null;
		while (cur && !alive.has(cur)) cur = byId.get(cur)?.parentId ?? null;
		await db.updateChat({ id: chatId, canonLeafId: cur }, { touchUpdatedAt: false });
	}

	/** The turn whose editor should open in Branch mode, set by `/branch` and claimed by the
	 *  transcript row, which opens its editor and clears this back to null. The editor is
	 *  the row's own state, so the composer can only ask for it. */
	branchTargetId = $state<string | null>(null);

	/** Re-attribute every user turn in a chat to `personaId` (or clear with null so they
	 *  read as a plain "You"). A deliberate after-the-fact rebind for imported/legacy chats
	 *  whose user messages carry no persona, distinct from the per-message lock at send time. */
	async setChatPersona(chatId: string, personaId: string | null): Promise<void> {
		await db.setChatUserPersona(chatId, personaId);
		await chatStore.refreshCurrentChat();
	}

	/** Swipes belong to the last assistant message, never a hidden or chapter-covered source.
	 * Cached rows keep arrow navigation immediate, including during memory refresh/failure.
	 * First loads still wait for matching chat coverage; generation rechecks fresh rows and chapters. */
	private canSwipe(messageId: string, messages?: Message[], scenes?: MemoryScene[]): boolean {
		const state = chatStore.currentChatState;
		if (!state || !memoryStore.loaded || memoryStore.activeChatId !== state.chat.id || state.chat.activeLeafId !== messageId || state.activePath.at(-1)?.id !== messageId) return false;
		const path = messages ? findActivePath(messages, messageId) : state.activePath;
		const last = path.at(-1);
		if (last?.id !== messageId || last.role !== 'assistant' || last.excludedFromPrompt) return false;
		if (!messages || !scenes) return !memoryStore.archivedMessageIds.has(messageId);
		return !resolveScenes(scenes, path, messages).some(r => r.status === 'active' && r.scene.source.some(s => s.id === messageId));
	}

	private async canSwipeFresh(chatId: string, messageId: string): Promise<boolean> {
		const [snapshot, scenes] = await Promise.all([chatStore.freshSnapshot(chatId), db.getMemoryScenes(chatId)]);
		return chatStore.currentChatState?.chat.id === chatId && snapshot.chat.activeLeafId === messageId &&
			this.canSwipe(messageId, snapshot.messages, scenes);
	}

	canSelectSwipe(messageId: string): boolean { return this.canSwipe(messageId); }

	async selectSwipe(messageId: string, variantId: string, expectedRevision: number): Promise<boolean> {
		if (this.warnIfBusy() || !this.canSwipe(messageId)) return false;
		const chatId = chatStore.activeChatId!;
		this.isProcessing = true;
		try {
			await db.selectMessageVariant({ chatId, messageId, variantId, expectedRevision });
			await chatStore.refreshChat(chatId);
			return true;
		} finally { this.isProcessing = false; }
	}

	async deleteSwipe(messageId: string, variantId: string, expectedRevision: number): Promise<boolean> {
		if (this.warnIfBusy() || !this.canSwipe(messageId)) return false;
		const chatId = chatStore.activeChatId!;
		this.isProcessing = true;
		try {
			await db.deleteMessageVariant({ chatId, messageId, variantId, expectedRevision });
			await chatStore.refreshChat(chatId);
			return true;
		} finally { this.isProcessing = false; }
	}

	/** The transcript pager only visits versions; it never follows a legacy subtree. */
	async navigateSwipe(messageId: string, direction: 'prev' | 'next'): Promise<void> {
		const turn = chatStore.currentChatState?.allMessages.find(message => message.id === messageId);
		if (!turn?.variants || !turn.selectedVariantId || turn.revision === undefined) return;
		const index = turn.variants.findIndex(variant => variant.id === turn.selectedVariantId);
		const target = turn.variants[index + (direction === 'next' ? 1 : -1)];
		if (target) await this.selectSwipe(messageId, target.id, turn.revision);
	}

	/** Legacy forest adapter retained for format-1 fixtures; live UI uses navigateSwipe. */
	async navigateToSibling(messageId: string, direction: 'prev' | 'next'): Promise<void> {
		if (this.warnIfBusy()) return;
		const state = chatStore.currentChatState;
		if (!state) throw new Error('No active chat');

		// Navigation uses the already loaded tree; saves are queued without delaying paint.
		const messages = state.allMessages;
		const message = messages.find((m) => m.id === messageId);

		if (!message) {
			// Message was deleted, just refresh
			await chatStore.refreshCurrentChat();
			return;
		}

		if (!this.canSwipe(messageId)) return;
		if (message.variants && message.selectedVariantId && message.revision !== undefined) {
			const index = message.variants.findIndex(variant => variant.id === message.selectedVariantId);
			const variant = message.variants[index + (direction === 'next' ? 1 : -1)];
			if (!variant) return;
			await this.selectSwipe(messageId, variant.id, message.revision);
			return;
		}

		// Existing alternatives stay saved, but only the last visible assistant can navigate them.
		const siblings = messages
			.filter((m) => m.parentId === message.parentId)
			.sort((a, b) => a.siblingIndex - b.siblingIndex);

		const currentIndex = siblings.findIndex((m) => m.id === messageId);
		const targetIndex = direction === 'prev' ? currentIndex - 1 : currentIndex + 1;
		const targetSibling = siblings[targetIndex];

		if (!targetSibling) {
			return;
		}

		const leafId = findDeepestLeafFromNode(messages, targetSibling.id);
		await chatStore.navigateToLeaf(leafId);
	}

	async retryMessageResponse(messageId: string, action: RegenerateAction | 'reply' = 'replace'): Promise<void> {
		if (this.warnIfPersonaPending()) return;
		if (this.busy) return;
		const state = chatStore.currentChatState;
		if (!state || state.activePath.at(-1)?.id !== messageId) return;
		const current = state.activePath.at(-1)!;
		if (action === 'add_variant' && !this.canSwipe(messageId)) return;
		if (action === 'reply') {
			if (current.role !== 'user') return;
		} else if (current.role === 'assistant' && current.parentId === null) {
			await this.generateOpeningScene('', action);
			return;
		}
		this.isProcessing = true;
		try {
			const [snapshot, scenes] = await Promise.all([
				chatStore.freshSnapshot(state.chat.id), db.getMemoryScenes(state.chat.id)
			]);
			if (snapshot.chat.activeLeafId !== messageId) return;
			const messages = snapshot.messages;
			const message = messages.find(m => m.id === messageId);
			if (action === 'add_variant' && !this.canSwipe(messageId, messages, scenes)) return;
			if (!message || (message.role !== 'user' && message.role !== 'assistant')) return;
			const parentId = message.role === 'user' ? message.id : message.parentId;
			if (!parentId) return;
			const conversationPlacement = snapshot.chat.conversationVersion === 2
				? await db.getConversationPlacement(state.chat.id, message.role === 'user' ? 'append' : action === 'replace' ? 'replace_variants' : 'add_variant') : null;
			if (conversationPlacement && conversationPlacement.expectedRevision !== snapshot.rev) return;
			const prompt = await this.prepare('regenerate', {
				chatId: state.chat.id, chatMessages: findActivePath(messages, parentId), lorebookTrigger: 'swipe',
				snapshot: { chat: snapshot.chat, scenes }
			});
			if (!prompt) return;
			const [fresh, freshScenes] = await Promise.all([
				chatStore.freshSnapshot(state.chat.id),
				action === 'add_variant' ? db.getMemoryScenes(state.chat.id) : Promise.resolve(undefined)
			]);
			if (chatStore.currentChatState?.chat.id !== state.chat.id || fresh.chat.activeLeafId !== messageId) return;
			if (action === 'add_variant' && !this.canSwipe(messageId, fresh.messages, freshScenes)) return;
			// Keep the selected reply and every alternative until the server commits success.
			// Only the siblings present when this request leaves may be replaced.
			await this.generateResponse(state.chat.id, parentId, prompt, {
				...(conversationPlacement ? { conversationPlacement } : {}),
				expectedLeafId: fresh.chat.activeLeafId,
				replacingMessageId: message.role === 'assistant' ? message.id : undefined,
				replaceMessageIds: action === 'replace' ? fresh.messages.filter(m => m.parentId === parentId).map(m => m.id) : undefined
			});
		} catch (error) {
			if (error instanceof Error && error.name !== 'AbortError') toastStore.failed('generate the new reply', error);
		} finally {
			this.isProcessing = false;
		}
	}

	async regenerateLastResponse(action: RegenerateAction = 'replace'): Promise<void> {
		const state = chatStore.currentChatState;
		if (!state || state.activePath.length === 0) return;

		const lastMessage = state.activePath[state.activePath.length - 1];
		await this.retryMessageResponse(lastMessage.id, action);
	}

	/** Stop whichever reply this chat's Stop button is standing for: the one this page is
	 *  writing, or the one it merely found running (a reply started before a reload, or on
	 *  another device), which travels by request id instead of a controller. */
	cancelGeneration(): void {
		if (this.abortController) {
			this.abortController.abort();
			return;
		}
		chatStore.stopLiveElsewhere();
	}

	/**
	 * Extend the newest assistant reply in place: rebuild the prompt that would regenerate
	 * it (the path up to its parent), append the reply so far as a trailing assistant turn
	 * plus the preset's continuation instruction, and stream the continuation into the
	 * existing bubble. On success the joined text and accumulated stats are written to the
	 * same row (never stamped as edited); a stop mid-stream keeps the tail that streamed and
	 * joins it like any other continuation, and a stop before the first token touches nothing.
	 */
	async continueMessage(): Promise<void> {
		if (this.warnIfPersonaPending()) return;
		if (this.isProcessing) return;
		const state = chatStore.currentChatState;
		if (!state) throw new Error('No active chat');
		const leaf = state.activePath[state.activePath.length - 1];
		if (!leaf || leaf.role !== 'assistant') {
			toastStore.warning('Continue needs the newest turn to be an AI reply');
			return;
		}

		this.isProcessing = true;

		try {
			// Fresh rows, never the state snapshot: the standing rule for long operations.
			const snapshot = await chatStore.freshSnapshot(state.chat.id);
			const allMessages = snapshot.messages;
			const target = allMessages.find((m) => m.id === leaf.id);
			if (!target) throw new Error('The reply to continue no longer exists.');
			if (snapshot.chat.activeLeafId !== target.id) throw new Error('The conversation moved before continuation. Review it again.');
			if (target.excludedFromPrompt) {
				toastStore.warning('Include this reply in the prompt before continuing it');
				return;
			}
			let continuation: import('#shared/conversation.ts').ContinuationContext | undefined;
			if (target.selectedVariantId && target.revision !== undefined) {
				const context = await db.getConversationPlacement(state.chat.id, 'append');
				if (!context || context.expectedRevision !== snapshot.rev || context.expectedLeafId !== target.id || context.expectedVariantId !== target.selectedVariantId) {
					throw new Error('The conversation changed before continuation. Review it again.');
				}
				continuation = { chatId: state.chat.id, messageId: target.id, variantId: target.selectedVariantId,
					expectedRevision: target.revision, contextFingerprint: context.contextFingerprint };
			}

			// The same prompt that generated the reply (its parent path), with the reply
			// itself riding as the assembly's continuation tail. A root reply (greeting /
			// opening scene) continues against an empty path.
			const path = target.parentId ? findActivePath(allMessages, target.parentId) : [];

			// The chat's own connection, exactly like a send or a regenerate: a continuation is
			// the same story turn, only picked up mid-sentence. The instruction that follows
			// the reply is the preset's `continuePrompt`, resolved inside assembly.
			// The trace this build produces is deliberately dropped: the turn already carries the
			// record of the scan that opened it, and a continuation is a second scan whose result
			// never shaped the text already on screen.
			const prompt = await this.prepare('continue', {
				chatId: state.chat.id,
				chatMessages: path,
				continuation: target,
				lorebookTrigger: 'continue'
			});
			if (!prompt) return;
			const { messages, target: callTarget, continuationSent, oneShotSteering } = prompt;
			if (chatStore.activeChatId !== state.chat.id) return;
			if (continuation) await db.validateMessageContinuation(continuation);
			if (chatStore.activeChatId !== state.chat.id) return;

			// After the review, never before it: the bubble must not sit there filling in
			// while the request behind it is still a question.
			this.abortController = new AbortController();
			chatStore.startStream(state.chat.id, { continuingMessageId: leaf.id });

			this.generationDispatched = true;
			const result = await llmService.complete(callTarget, {
				messages,
				source: 'continue',
				continuation: continuation ? { ...continuation, continuationSent: continuationSent ?? target.content, spendSteeringIds: oneShotSteering.map(note => note.id), responseRules: prompt.responseRules } : undefined,
				onToken: (token) => {
					chatStore.appendStreamingContent(token);
				},
				onThinkingToken: (token) => {
					chatStore.appendStreamingThinking(token);
				},
				onRetry: (notice) => chatStore.setStreamRetry(notice),
				onRetryAttempt: (runningMs) => chatStore.restartStreamTimer(runningMs),
				signal: this.abortController.signal
			});
			// Teach the per-model token calibration from the provider's real prompt_tokens.
			await this.recordCalibration(result.model, messages, result.usage.promptTokens);

			if (!result.content.trim()) {
				// A stop before the first token is the user's own doing, not a model that
				// answered with nothing, so it passes silently.
				if (result.finishReason !== 'cancelled') toastStore.warning('The model returned no continuation text');
				return;
			}
			if (!result.committedMessageId) {
				if (joinContinuation(target.content, result.content, continuationSent) === target.content) {
					toastStore.warning('The model only restated the existing reply, so nothing was added');
				}
				return;
			}
			// The persisted body already includes the tail; stop previewing it before adoption.
			chatStore.endStream();
			await chatStore.refreshChat(state.chat.id);
			await chatStore.pushSteeringHistory(state.chat.id, spentSteeringTexts(oneShotSteering, result));
		} catch (error) {
			// A stop the server never answered: nothing streamed back, so the stored turn
			// stays untouched (the kept-tail case resolves normally above).
			if (!(error instanceof Error && error.name === 'AbortError')) {
				chatStore.endStream();
				await this.refreshAfterFailure(state.chat.id);
				toastStore.failed('continue the reply', error);
			}
		} finally {
			this.generationDispatched = false;
			chatStore.endStream();
			this.abortController = null;
			this.isProcessing = false;
		}
	}

	/**
	 * Write an opening scene as a new ROOT sibling: a beginning beside the ones the chat
	 * already holds, never a replacement for them. A card's greetings are root siblings and
	 * multiple roots are legal, so an opening is one more of the same kind and every surface
	 * that walks the tree handles it without being told.
	 *
	 * `direction` is what the reader typed. Blank means "surprise me"; there is no magic
	 * string for that, because a sentinel the caller has to spell is a second contract.
	 */
	async generateOpeningScene(direction: string, action: RegenerateAction = 'add_variant'): Promise<void> {
		if (this.warnIfPersonaPending()) return;
		if (this.busy) return;
		const last = chatStore.currentChatState?.activePath.at(-1);
		if (action === 'add_variant' && last && (last.parentId !== null || !this.canSwipe(last.id))) return;
		// The Opening Scene engine can be switched off app-wide (Settings → Engines). Every
		// trigger hides or refuses when it's off; fail loud if something calls in anyway.
		if (!featurePromptsStore.openingSceneEnabled) throw new Error('Opening Scene is turned off in Settings → Engines');
		this.isProcessing = true;

		const state = chatStore.currentChatState;
		if (!state) {
			this.isProcessing = false;
			throw new Error('No active chat');
		}

		this.abortController = new AbortController();
		const openingLeaf = state.activePath.at(-1);
		const replacingOpening = openingLeaf?.role === 'assistant' && openingLeaf.parentId === null ? openingLeaf.id : undefined;
		chatStore.startStream(state.chat.id, { openingScene: !replacingOpening, replacingMessageId: replacingOpening });

		try {
			const chat = await db.getChat(state.chat.id);
			if (!chat) throw new Error('Chat not found');
			if (action === 'add_variant' && openingLeaf && !await this.canSwipeFresh(state.chat.id, openingLeaf.id)) return;
			const conversationPlacement = state.chat.conversationVersion === 2
				? await db.getConversationPlacement(state.chat.id, replacingOpening ? action === 'replace' ? 'replace_variants' : 'add_variant' : 'append') : undefined;

			// Create a virtual user message for {{chatHistory}} to inject (not saved to DB)
			const sceneIdea = direction.trim() || 'Surprise me with a compelling opening scene.';
			const openingSceneTemplate = featurePromptsStore.promptFor('openingScene');
			// Global engine macros first, then the flow's own {{idea}} key, a call-site
			// substitution deliberately not a macros.ts entry. It is NOT {{scenario}}:
			// that macro belongs to the character card's scenario field, which resolves
			// normally here alongside this direction.
			const openingSceneContext = await withTokenizers(() => buildLiveMacroContext({ templates: [openingSceneTemplate], target: { engine: 'opening-scene' } }));
			const openingSceneAuthored = applyContextIfs(openingSceneTemplate, openingSceneContext);
			const openingSceneDirection = await withTokenizers(() => substitute(openingSceneAuthored, {
				...resolveMacroValues(openingSceneAuthored, openingSceneContext),
				idea: sceneIdea
			}));

			const virtualUserMessage: Message = {
				id: 'virtual-opening-scene',
				chatId: state.chat.id,
				parentId: null,
				role: 'user',
				content: openingSceneDirection,
				personaId: null,
				branchLabel: null,
				thinking: null,
				attachments: null,
				createdAt: Date.now(),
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
				lorebook: null,
				siblingIndex: 0
			};

			// Same steering flush as generateResponse: the prompt builder reads the db rows.
			await steeringStore.flush();
			// Build prompt with the virtual user message as the entire chat path, so
			// {{chatHistory}} injects the direction as the one user turn. Rides the engine
			// target: Opening Scene resolves to its own assignment on the Connections page,
			// and assembly must follow the serving connection.
			const { messages, target: callTarget, lorebook, oneShotSteering, responseRules } = await buildPromptMessages({
				chatId: chat.id,
				chatMessages: [virtualUserMessage],
				target: { engine: 'opening-scene' }
			});

			// Written by the SERVER when the model stops, like any reply. A root sibling,
			// appended after whatever roots are already there, with the sibling index and the
			// root claim both resolved against fresh rows inside the commit's own transaction
			// rather than read here and used a paragraph later. No user turn is saved: the
			// direction was context, not something the reader said in the story.
			if (action === 'add_variant' && openingLeaf && !await this.canSwipeFresh(state.chat.id, openingLeaf.id)) return;
			this.generationDispatched = true;
			const result = await llmService.complete(callTarget, {
				messages,
				source: 'opening-scene',
				onToken: (token) => {
					chatStore.appendStreamingContent(token);
				},
				onThinkingToken: (token) => {
					chatStore.appendStreamingThinking(token);
				},
				onRetry: (notice) => chatStore.setStreamRetry(notice),
				onRetryAttempt: (runningMs) => chatStore.restartStreamTimer(runningMs),
				signal: this.abortController.signal,
				commit: {
					...(conversationPlacement ? { placement: conversationPlacement } : {}),
					chatId: state.chat.id,
					parentId: null,
					// The reader asked for this beginning, so it is the one they land on, unless
					// they moved on while it was being written. Off the fresh row rather than the
					// store's snapshot: this is a claim about where the chat stands right now.
					expectedLeafId: chat.activeLeafId,
					replaceMessageIds: action === 'replace'
						? (await chatStore.freshMessages(state.chat.id)).filter(m => m.parentId === null).map(m => m.id)
						: undefined,
					claimsRoot: true,
					lorebook,
					spendSteeringIds: oneShotSteering.map((note) => note.id),
					responseRules
				}
			});

			// Same stop contract as generateResponse: keep what streamed, and treat a stop
			// before the first token as a plain abort (nothing to persist).
			if (!result.committedMessageId) return;

			// Teach the per-model token calibration from the provider's real prompt_tokens.
			await this.recordCalibration(result.model, messages, result.usage.promptTokens);

			await chatStore.refreshChat(state.chat.id);

			// Steering rode this opening scene too: the notes were spent inside the commit,
			// and this is the reuse list they leave behind.
			await chatStore.pushSteeringHistory(state.chat.id, spentSteeringTexts(oneShotSteering, result));
		} catch (error) {
			if (error instanceof Error && error.name === 'AbortError') {
				// User cancelled
			} else if (error instanceof Error) {
				// Same re-read as generateResponse: the scene is the server's to write, so a
				// break here does not mean none landed.
				await this.refreshAfterFailure(state.chat.id);
				toastStore.failed('generate the opening scene', error);
			}
		} finally {
			this.generationDispatched = false;
			chatStore.endStream();
			this.abortController = null;
			this.isProcessing = false;
		}
	}

	/**
	 * Add one turn to the end of the visible path and generate nothing.
	 *
	 * The composer's two Insert rows pass no content and leave an empty turn to type into;
	 * `/say` passes the line the user already typed. Same insert either way, which is what
	 * keeps "a turn that asks for no reply" a single recipe.
	 */
	async insertDummyMessage(role: 'user' | 'assistant', content = ''): Promise<void> {
		if (this.warnIfBusy()) return;
		const state = chatStore.currentChatState;
		if (!state) throw new Error('No active chat');

		const dummyMessage = await this.createMessage({
			chatId: state.chat.id,
			parentId: state.chat.activeLeafId,
			role,
			content,
			siblingIndex: await db.getNextSiblingIndex(state.chat.id, state.chat.activeLeafId)
		});

		if (!state.chat.rootMessageId) {
			await db.updateChat(
				{
					id: state.chat.id,
					rootMessageId: dummyMessage.id,
					activeLeafId: dummyMessage.id
				},
				{ touchUpdatedAt: true }
			);
		} else {
			await db.updateChatActiveLeaf(state.chat.id, dummyMessage.id, { touchUpdatedAt: true });
		}

		await chatStore.refreshCurrentChat();
	}

	private async createMessage(
		data: Partial<Message> & {
			chatId: string;
			role: 'user' | 'assistant' | 'system';
			content: string;
		}
	): Promise<Message> {
		const message = this.buildMessageRow(data);
		const context = chatStore.currentChatState?.chat.conversationVersion === 2 ? await db.getConversationPlacement(data.chatId, 'append') : null;
		const personaVersionId = message.role === 'user' ? chatPersonaVersionClaim(chatStore.activeChat) : undefined;
		if (context) await db.appendConversationTurn(message, context, personaVersionId);
		else await this.persistMessageRow(message, personaVersionId);
		return message;
	}

	/**
	 * The row a turn will be, before it is one. Split from the insert for the send path,
	 * which has to show the reader the prompt this turn produces before writing it: the
	 * object it reviews and the object it stores are then the same one by construction.
	 */
	private buildMessageRow(
		data: Partial<Message> & {
			chatId: string;
			role: 'user' | 'assistant' | 'system';
			content: string;
		}
	): Message {
		return {
			id: crypto.randomUUID(),
			chatId: data.chatId,
			parentId: data.parentId ?? null,
			role: data.role,
			content: data.content,
			// Lock the persona this message belongs to. New user messages capture the persona
			// the chat is being played as; branches/clones pass the source message's personaId
			// to inherit it. Assistant/system messages never carry a persona.
			personaId:
				data.role === 'user'
					? data.personaId !== undefined
						? data.personaId
						: chatPersonaEntry(chatStore.activeChat)?.id ?? null
					: null,
			branchLabel: data.branchLabel ?? null,
			thinking: data.thinking ?? null,
			attachments: data.attachments?.length ? data.attachments : null,
			createdAt: Date.now(),
			editedAt: null,
			minorEditedAt: null,
			// New turns do not carry legacy sprite metadata.
			spriteLabel: null,
			model: data.model ?? null,
			provider: data.provider ?? null,
			tokensPrompt: data.tokensPrompt ?? null,
			tokensCompletion: data.tokensCompletion ?? null,
			finishReason: data.finishReason ?? null,
			generationMs: data.generationMs ?? null,
			firstTokenMs: data.firstTokenMs ?? null,
			reasoningMs: data.reasoningMs ?? null,
			// Only a generation carries one. Every other door into this method (inserted turns,
			// seeded greetings, branches, clones) leaves it null, which is the honest answer:
			// no scan ran for that row.
			lorebook: data.lorebook ?? null,
			siblingIndex: data.siblingIndex ?? 0
		};
	}

	private async persistMessageRow(message: Message, personaVersionId?: string | null): Promise<void> {
		await db.insertMessage(message, personaVersionId);
		// Keep the chat→persona index in step with the persona this message just locked
		// in, so the welcome/chat lists show whose persona the chat belongs to.
		if (message.role === 'user') chatCastStore.setPersonaForChat(message.chatId, message.personaId);
	}

	/**
	 * Re-read a chat on the way out of a failed generation, so a reply the server did land
	 * before the break is on screen rather than waiting for the next thing that refreshes.
	 *
	 * It must not throw: `loadChatState` does when the chat is gone, which is exactly the
	 * case a remote delete produces, and a refresh raising from inside a catch would replace
	 * the failure it was meant to precede with "Chat <id> not found". The failure it hides is
	 * already being surfaced by the caller, so this one only needs the console.
	 */
	private async refreshAfterFailure(chatId: string): Promise<void> {
		try {
			await chatStore.refreshChat(chatId);
		} catch (refreshError) {
			console.error('[chat] post-failure refresh failed:', refreshError);
		}
	}

	/**
	 * Spend the one-shot steering notes that rode a generation, and record their texts in
	 * the chat's reuse history. Called ONLY after a persisted success, never on an abort,
	 * an error, or continue's no-new-content soft return, so a failed steered turn keeps
	 * its guidance armed for the retry.
	 *
	 * Continue is the only caller left: the two paths the server commits spend inside that
	 * commit, because the page that asked for them may never come back. It takes the notes
	 * the PROMPT resolved rather than whatever is active now, the same rule, so a note the
	 * reader armed for the next turn while this one was running is not burned by it.
	 */
	/**
	 * Build a generation's prompt and put it through the hold, before this path has written
	 * anything at all.
	 *
	 * Null is the reader cancelling the review, and every caller reads it the same way: leave
	 * the chat exactly as they found it. That is why the hold lives here rather than beside
	 * the LLM call. A turn already inserted or a leaf already moved would have to be undone,
	 * and an undo is not what "cancel" means.
	 *
	 * What comes back carries the reader's edits as its messages and everything else the
	 * build resolved untouched: the lorebook trace and the one-shot steering ids describe the
	 * scan and the guidance that shaped this prompt, which happened either way.
	 */
	private async prepare(gate: HoldGate, context: PromptBuildContext): Promise<BuiltPrompt | null> {
		// Commit any steering-note edit still sitting in its debounce window: the prompt
		// builder reads the note rows from the db, not the store's copy.
		await steeringStore.flush();
		const built = await buildPromptMessages(context);
		const approved = await promptHoldStore.review(gate, built.messages, built.target);
		if (!approved) return null;
		return { ...built, messages: approved };
	}

}

export const messageStore = new MessageStore();
