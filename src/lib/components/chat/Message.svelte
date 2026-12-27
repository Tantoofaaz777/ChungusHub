<script module lang="ts">
	import type { EditAction } from '#lib/types/chat.ts';

	export interface MessageEditDraft {
		original: string;
		content: string;
		mode: EditAction;
		source: { variantId: string; expectedRevision: number } | null;
	}
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import type { Message, DeleteAction } from '#lib/types/chat.ts';
	import MessageActions from './MessageActions.svelte';
	import MessageEditor from './MessageEditor.svelte';
	import SwipeNavigator from './SwipeNavigator.svelte';
	import OpeningScenePopover from './OpeningScenePopover.svelte';
	import MessageReasoning from './MessageReasoning.svelte';
	import MessageAvatar from './MessageAvatar.svelte';
	import MessageMeta from './MessageMeta.svelte';
	import MessageHeader from './MessageHeader.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import HoldToConfirmButton, { holdMsForBlast } from '#lib/components/ui/HoldToConfirmButton.svelte';
	import { deleteGuard } from '#lib/stores/delete-guard.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { chatCursor } from '#lib/stores/chatCursor.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { themeStore } from '#lib/stores/theme.svelte.ts';
	import { generalSettingsStore } from '#lib/stores/general-settings.svelte.ts';
	import { renderMarkdown, renderMarkdownCached } from '#lib/utils/markdown.ts';
	import { timedForStream } from '#lib/utils/stream-paint-budget.ts';
	import { renderedHtml } from '#lib/actions/renderedHtml.ts';
	import { editOnDoublePress } from '#lib/actions/editOnDoublePress.ts';
	import { copyText } from '#lib/utils/clipboard.ts';
	import { readAloudText } from '#lib/utils/read-aloud-text.ts';
	import { readAloudStore } from '#lib/stores/read-aloud.svelte.ts';
	import { readAloudHighlight } from '#lib/actions/readAloudHighlight.svelte.ts';
	import { previewContinuation } from '#lib/utils/continuation.ts';
	import { chatDisplay } from '#lib/stores/chat-display.svelte.ts';
	import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { canSpliceMessage } from '#lib/utils/message-tree.ts';
	import { deletionStats } from '#lib/utils/response-versions.ts';
	import { countTokens } from '#lib/tokenizer/index.ts';
	import { tokenEstimate } from '#lib/tokenizer/reactive.svelte.ts';
	import { liveTokenCount } from '#lib/utils/live-token-count.svelte.ts';
	import { liveGenerationTime } from '#lib/utils/live-generation-time.svelte.ts';
	import { imageService } from '#lib/services/imageService.ts';
	import ImageLightbox from '#lib/components/ui/ImageLightbox.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import LorebookTraceList from '#lib/components/lorebook/LorebookTraceList.svelte';
	import { storyRoleName } from '#lib/types/library.ts';
	import { fromAction } from 'svelte/attachments';

	/** Position in `imageAttachments` open in the full-size viewer; null = closed. */
	let viewerIndex = $state<number | null>(null);

	/** The lorebook reading for this turn, open or not. */
	let loreOpen = $state(false);
	let loreMounted = $state(false);

	// Mounted shut and opened a tick later: a dialog that mounts already open has nothing to
	// animate from.
	async function openLore() {
		loreMounted = true;
		await tick();
		loreOpen = true;
	}

	interface Props {
		message: Message;
		/** 1-based position in the visible transcript: purely positional, renumbers on delete. */
		ordinal: number;
		/** Turns back from the newest one on screen, 0 = newest. What a depth-bounded regex
		 *  rule is measured against; MessageList counts it, including the turn a live stream
		 *  is about to become. */
		depth: number;
		versionCount: number;
		versionIndex: number;
		isLast: boolean;
		allMessages: Message[];
		editorDrafts: Map<string, MessageEditDraft>;
		/** This message has been folded into chat memory (a "ghost": recalled, not sent verbatim). */
		archived?: boolean;
		memorySelected?: boolean;
		/** Live continuation streaming into this turn (continue flow): the partial tail
		 *  renders as part of the bubble; the stored row is only written when it completes. */
		streamTail?: string | null;
		streamTailThinking?: string | null;
		/** A new swipe replaces the displayed body while leaving the saved turn intact. */
		streamReplacement?: boolean;
	}

	let {
		message,
		ordinal,
		depth,
		versionCount,
		versionIndex,
		isLast,
		allMessages,
		editorDrafts,
		archived = false,
		memorySelected = false,
		streamTail = null,
		streamTailThinking = null,
		streamReplacement = false
	}: Props = $props();

	/** The viewer shows only the selected version's pictures. */
	let imageAttachments = $derived(streamReplacement ? [] : (message.attachments ?? []).filter((a) => a.kind === 'image').map((a) => a.path));

	// Edit rewrites the captured version; Branch copies its prefix into an independent chat.
	let editorDraft = $derived(editorDrafts.get(message.id));
	let isEditing = $derived(editorDraft !== undefined);
	let focusEditor = $state(false);
	let bookmarkBusy = $state(false);
	async function toggleBookmark() {
		if (bookmarkBusy) return;
		bookmarkBusy = true;
		try { await messageStore.setBookmarked(message.id, !message.isBookmarked); }
		finally { bookmarkBusy = false; }
	}
	// Mounted and open are separate: a Dialog born already open plays no entrance, and one
	// unmounted as it shuts plays no exit.
	let deleteDialogMounted = $state(false);
	let deleteDialogOpen = $state(false);
	let pendingDelete: DeleteAction | null = null;
	let confirmingLater = $state(false);
	let deleteDialogBody = $state<HTMLDivElement>();

	const deleteBlast = $derived(deletionStats(allMessages, message.id));
	const hasBelow = $derived(deleteBlast.turns > 1);
	const savedVersions = $derived(message.variants?.length || 1);
	const canDeleteThis = $derived(!hasBelow || canSpliceMessage(allMessages, message.id));
	const deleteTitle = $derived(confirmingLater ? 'Delete these messages?' : 'Delete this message?');
	const confirmVersions = $derived(confirmingLater ? deleteBlast.versions : savedVersions);

	async function handleEdit(newContent: string, action: EditAction) {
		// Ask before closing: a busy store rejects the edit, and closing first would
		// throw away the draft the user just wrote.
		if (messageStore.warnIfBusy()) return;
		const draft = editorDraft;
		const id = message.id;
		if (await messageStore.editMessage(id, newContent, action, draft?.source ?? {}) && editorDrafts.get(id) === draft) {
			editorDrafts.delete(id);
		}
	}

	function closeEditor() {
		editorDrafts.delete(message.id);
	}

	async function handleDeleteClick() {
		confirmingLater = false;
		deleteDialogMounted = true;
		await tick();
		deleteDialogOpen = true;
	}

	async function requestDeleteLater() {
		if (deleteGuard.asks) {
			confirmingLater = true;
			await tick();
			deleteDialogBody?.querySelector<HTMLButtonElement>('[data-dialog-initial-focus]')?.focus({ preventScroll: true });
			return;
		}
		deleteTurn('with_descendants');
	}

	// The turn goes once the dialog has left: deleting it takes this component, and the
	// dialog with it, off the screen at once.
	function deleteTurn(action: DeleteAction) {
		pendingDelete = action;
		deleteDialogOpen = false;
		// Backstop for a motion that never reports its end (reduced motion, a hidden tab).
		setTimeout(handleDeleteDialogClosed, 600);
	}

	function cancelDelete() {
		deleteDialogOpen = false;
	}

	async function handleDeleteDialogClosed() {
		if (deleteDialogOpen) return;
		deleteDialogMounted = false;
		const action = pendingDelete;
		pendingDelete = null;
		if (!action) return;
		try {
			await messageStore.deleteMessage(message.id, action);
		} catch (error) { toastStore.failed('delete the turn', error); }
	}

	async function handleRegenerateClick() {
		await messageStore.retryMessageResponse(message.id, 'replace');
	}

	function handleBranchClick() {
		openEditor('create_branch');
	}

	// `/branch` names the newest turn and its row opens its own editor. The editor is this
	// component's state, so the composer can ask for it and nothing more.
	let branchTargetId = $derived(messageStore.branchTargetId);

	$effect(() => {
		if (branchTargetId !== message.id) return;
		messageStore.branchTargetId = null;
		// An editor already open belongs to the button that opened it. Flipping its mode would
		// silently change what Save does (a rewrite becomes a fork), so refuse out loud instead:
		// the composer stays typeable while a turn is being edited, so this is reachable.
		if (isEditing) {
			toastStore.warning('That turn is already open in the editor');
			return;
		}
		handleBranchClick();
	});

	function handleEditClick() {
		openEditor('save_only');
	}

	function openEditor(mode: EditAction) {
		focusEditor = true;
		editorDrafts.set(message.id, {
			original: message.content,
			content: message.content,
			mode,
			source: message.selectedVariantId && message.revision !== undefined
				? { variantId: message.selectedVariantId, expectedRevision: message.revision } : null
		});
	}

	async function handleSwipeNavigate(direction: 'prev' | 'next') {
		if (!showSwipes || messageStore.busy) return;
		try {
			if (direction === 'next' && canGenerateSwipe && versionIndex >= versionCount - 1) {
				await messageStore.retryMessageResponse(message.id, 'add_variant');
			} else {
				await messageStore.navigateSwipe(message.id, direction);
			}
		} catch (error) { toastStore.failed('change the response', error); }
	}

	// ===== The keyboard on this turn =====
	// The cursor IS focus on this card (architecture/chat-sessions.md, "The message cursor"),
	// and that is what lets these be bare letters: on a turn the keyboard sits on a card, never
	// in a box that takes text, so nothing has to be modified to stay out of the way of typing.
	let cursored = $derived(chatCursor.id === message.id);

	/**
	 * Focus arrives two ways and only one of them is navigation: the keyboard doors land here,
	 * and so does a pointer press, since the browser hands focus to the nearest focusable
	 * ancestor of whatever was clicked. Only the first may mark the cursor, or reading a story
	 * with the mouse would paint a ring on the last turn touched, with nothing to clear it: the
	 * ring says where the KEYBOARD is, which is a claim a click never makes.
	 *
	 * `:focus-visible` is the browser's own answer to which kind of focus this was. It never
	 * matches a click or a tap, and it does match a programmatic focus that followed a keypress,
	 * which is what the hint labels and the focus keys do: that is what lets those two reach a
	 * turn without knowing anything about turns.
	 */
	function handleRowFocus(e: FocusEvent & { currentTarget: EventTarget & HTMLElement }) {
		if (e.currentTarget.matches(':focus-visible')) chatCursor.mark(message.id);
	}

	function handleRowKeydown(e: KeyboardEvent) {
		// Only while the cursor is on this turn. A pointer press focuses the row without marking
		// it, and a bare `E` opening an editor on a card wearing no ring would be a key landing
		// where nothing on screen says it lands.
		if (!cursored) return;
		// Only while the keyboard is on the CARD itself. Everything inside it owns its own keys
		// (the editor, the menus, a link in the prose), and one of their events passing through
		// here on the way up is not this turn being addressed.
		if (e.target !== e.currentTarget) return;
		// A modified key belongs to the workspace's own shortcuts, Alt+↑ included.
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		switch (e.key.toLowerCase()) {
			case 'arrowup':
				chatCursor.step(-1);
				break;
			case 'arrowdown':
				chatCursor.step(1);
				break;
			case 'arrowleft':
				if (showSwipes && versionIndex > 0) void handleSwipeNavigate('prev');
				break;
			case 'arrowright':
				if (showSwipes && (versionIndex < versionCount - 1 || canGenerateSwipe)) void handleSwipeNavigate('next');
				break;
			// Every one of these is this row's own button and never a second path to the act:
			// Delete opens its dialog; regeneration replaces the swipes directly.
			case 'e':
				handleEditClick();
				break;
			case 'b':
				handleBranchClick();
				break;
			case 'r':
				if (showRegenerate || (isLast && isUser)) void handleRegenerateClick();
				break;
			case 'c':
				void handleCopy().catch(error => toastStore.failed('copy the message', error));
				break;
			case 'delete':
			case 'backspace':
				handleDeleteClick();
				break;
			default:
				return;
		}
		e.preventDefault();
	}

	async function handleCopy() {
		await copyText(streamReplacement ? displayedContent : message.content);
	}

	function handleReadAloud() {
		// Display-only regex may turn hidden comments into visible widgets. Speech uses
		// the stored message, resolving identities without inheriting that presentation.
		const androidVoice = message.role === 'assistant' ? chatStore.featureState(message.chatId).androidVoice : undefined;
		return readAloudStore.start(
			speechText,
			`${chatStore.activeChat?.title || 'Chat'} · #${ordinal}`,
			`message:${message.chatId}:${message.id}`,
			androidVoice
		);
	}

	const isUser = $derived(message.role === 'user');
	// Resolve the persona this message was sent with: locked per-message, NOT the global
	// active persona. Switching the active persona must never re-label past messages.
	const userPersona = $derived.by(() => {
		const pid = message.personaId;
		if (message.role !== 'user' || !pid) return null;
		const entry = characterLibraryStore.entries.find((e) => e.id === pid && e.type === 'persona');
		return entry
			? {
					name: storyRoleName(entry.identity),
					imageUrl: entry.identity.imageUrl ?? null,
					portraitFocus: entry.identity.portraitFocus
				}
			: null;
	});
	const assistantSpeaker = $derived.by(() => {
		const cid = chatStore.activeChat?.characterId;
		if (!cid) return null;
		const entry = characterLibraryStore.entries.find((e) => e.id === cid);
		return entry
			? {
					name: storyRoleName(entry.identity),
					imageUrl: entry.identity.imageUrl ?? null,
					portraitFocus: entry.identity.portraitFocus
				}
			: null;
	});
	const speakerName = $derived(
		message.role === 'user'
			? userPersona?.name?.trim() || 'You'
			: message.role === 'assistant'
				? assistantSpeaker?.name?.trim() || 'Assistant'
				: 'System'
	);
	const userPortrait = $derived(message.personaPortrait === undefined ? userPersona : message.personaPortrait);
	const speakerImagePath = $derived(
		message.role === 'user'
			? userPortrait?.imageUrl ?? null
			: message.role === 'assistant'
				? assistantSpeaker?.imageUrl ?? null
				: null
	);
	const speakerFocus = $derived(
		message.role === 'user' ? userPortrait?.portraitFocus : assistantSpeaker?.portraitFocus
	);
	// Only the actual last message owns swipes; hiding it never moves the bar to an older turn.
	// Wait for chapter coverage before exposing navigation on a newly opened chat.
	// `loaded` stays true during same-chat refreshes and failures. Gating on `refreshing`
	// or `loadError` would unmount this pager on reconnect and change the message's height.
	const showSwipes = $derived(
		isLast && message.role === 'assistant' && !message.excludedFromPrompt && !archived &&
		memoryStore.loaded && memoryStore.activeChatId === message.chatId
	);
	const canWriteOpening = $derived(
		isLast && message.parentId === null && message.role === 'assistant' && featurePromptsStore.openingSceneEnabled
	);
	let openingDialogOpen = $state(false);

	function handleGenerateOpening(direction: string) {
		if (!showSwipes) return;
		// The store toasts its own generation failures; only its throw-guards reach here, and
		// the button is gated on the one this row can see.
		void messageStore.generateOpeningScene(direction).catch((error) => {
			toastStore.failed('generate the opening scene', error);
		});
	}

	const showRegenerate = $derived(
		isLast && message.role === 'assistant' && (message.parentId !== null || canWriteOpening)
	);
	const canGenerateSwipe = $derived(showSwipes && (message.parentId !== null || canWriteOpening));
	const messageTokens = $derived(tokenEstimate(() => countTokens(message.content, message.model ?? undefined)));
	// Assistant turns carry the provider's real completion token count, so show that rather
	// than a local estimate. User turns have no per-message actual (the API only reports
	// whole-prompt tokens), so they stay estimated.
	const actualTokens = $derived(
		message.role === 'assistant' && message.tokensCompletion ? message.tokensCompletion : null
	);
	// Shown directly in the meta row; "~" marks a local estimate.
	const tokenLabel = $derived(
		actualTokens !== null
			? `${actualTokens.toLocaleString()} tok`
			: messageTokens === null ? '… tok' : `~${messageTokens} tok`
	);
	// Continue flow: the live tail joins the stored content through the preview rule (the
	// final write's seam rule, plus a hold on tails that are still pure restatement, so a
	// model re-typing the message never paints it duplicating itself). The anchor is the
	// content with self-refs expanded: the model restates the expanded text it was sent,
	// not the stored macros. Any new reasoning streams in after the stored block.
	const displayedContent = $derived(
		streamReplacement ? streamTail ?? '' : streamTail != null
			? previewContinuation(
					message.content,
					streamTail,
					chatDisplay.expand(message.content)
				)
			: message.content
	);
	const liveThinking = $derived(
		streamReplacement ? streamTailThinking ?? '' : streamTailThinking
			? message.thinking
				? message.thinking + '\n\n' + streamTailThinking
				: streamTailThinking
			: message.thinking
	);
	// The emptiness check lives here, not in MessageReasoning: the box is a pure
	// renderer, so a whitespace-only reasoning string never mounts an empty shell.
	const hasReasoning = $derived(Boolean(liveThinking?.trim()));
	// The story text as it reaches the page: display-scope regex rules (measured against this
	// turn's depth), then live identity macros, then markdown. Derived rather than inlined
	// so the action below re-runs on exactly these inputs and nothing else.
	const bodyText = $derived(chatDisplay.text(displayedContent, message.role, depth));
	// A refreshed row or visibility flag can invalidate preprocessing without changing
	// its result. Keep that string boundary so unchanged prose never reparses/sanitizes.
	// A live tail (continue / replace) renders a new string per repaint: time it for the
	// stream's pacing and keep it out of the settled-turn cache. A settled turn is cached,
	// so paging back over it does not parse and sanitize it again.
	const receivingStream = $derived(streamReplacement || streamTail != null);
	const bodyHtml = $derived(receivingStream
		? timedForStream(() => renderMarkdown(bodyText))
		: renderMarkdownCached(bodyText));
	// Lazy: only the message being read needs a plain-text source. Reuse it per sentence.
	const speechText = $derived(readAloudText(chatDisplay.expand(message.content)));
	// Portraits style renders the portrait INSIDE the card (floated top-left),
	// so the outer avatar column has to come off the DOM, not just hide.
	const isPortraitStyle = $derived(themeStore.appearance.chatStyle === 'portrait');
	// Null suppresses the badge; MessageAvatar renders it only when given a number.
	const avatarOrdinal = $derived(themeStore.appearance.showMessageNumbers ? ordinal : null);
	// No portrait column to hang the #N badge and the timer off: the Portraits setting
	// is off, or Byline places a compact portrait in the header. Both readouts stay in
	// the meta row rather than vanishing, because a visibility toggle silently killing two
	// OTHER visibility toggles is a lie, not a layout.
	const isByline = $derived(themeStore.appearance.chatStyle === 'byline');
	const avatarsHidden = $derived(!themeStore.appearance.showAvatars);
	const metaReadouts = $derived(avatarsHidden || isByline);
	// Meta-row visibility knobs (Settings → Layout): a null prop drops that piece.
	// Tokens render directly; provider/model use the hover-or-tap info hint.
	// Gating tokens here also skips the countTokens estimate while it's off ($derived is lazy).
	const showTimestamps = $derived(themeStore.appearance.showTimestamps);
	const showModelName = $derived(themeStore.appearance.showModelName);
	const showTokenCount = $derived(themeStore.appearance.showTokenCount);
	const showGenerationTime = $derived(themeStore.appearance.showGenerationTime);
	const generationTimer = liveGenerationTime({
		startedAt: () => streamReplacement ? chatStore.stream?.startedAt ?? null : null,
		enabled: () => showGenerationTime
	});
	const generationDuration = $derived(showGenerationTime
		? streamReplacement ? generationTimer.value : message.generationMs
		: null);
	const replacementTokens = liveTokenCount({ text: () => displayedContent,
		enabled: () => showTokenCount && streamReplacement, streaming: () => streamReplacement,
		identity: () => chatStore.stream });
	// The pill appears only where a scan actually happened: a turn that consulted no book at
	// all (no lorebook linked, an imported chat, a seeded greeting) has nothing to report, and
	// a pill reading zero on every reply would be noise for everyone not using lorebooks.
	const loreTrace = $derived(
		!streamReplacement && message.lorebook && (message.lorebook.records.length > 0 || message.lorebook.silent > 0)
			? message.lorebook
			: null
	);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- the card is where the
     message cursor parks, so it takes focus and the turn's own keys; it stays out of the
     tab order (tabindex -1) because Tab through a long transcript is not navigation. -->
<article
	id="msg-{message.id}"
	class={['message-row group fade-in', {
		'message-archived': !streamReplacement && (archived || message.excludedFromPrompt),
		'message-memory-selected': memorySelected,
		'message-excluded': !streamReplacement && message.excludedFromPrompt,
		'message-editing': isEditing,
		'message-row-cursor': cursored
	}]}
	tabindex="-1"
	aria-busy={streamReplacement}
	data-stream-replacement={streamReplacement || undefined}
	data-hint
	onfocus={handleRowFocus}
	onkeydown={handleRowKeydown}
	aria-label="{message.role} message{streamReplacement ? ' (generating)' : message.excludedFromPrompt ? ' (excluded from prompt)' : archived ? ' (in memory)' : ''}"
>
	<div class="message-inner">
		<div class="message-main {isUser ? 'message-main-user' : 'message-main-assistant'}">
			{#if !isPortraitStyle && !isByline && !avatarsHidden}
				<MessageAvatar
					role={message.role}
					name={speakerName}
					imagePath={speakerImagePath}
					focus={speakerFocus}
					ordinal={avatarOrdinal}
					durationMs={generationDuration}
				/>
			{/if}

			<div class="message-body">
				<div class="message-rail {isUser ? 'message-rail-user' : 'message-rail-assistant'}">
					<div class="message-bubble-shell {isUser ? 'message-bubble-shell-user' : 'message-bubble-shell-assistant'}">
						<!-- data-message-card: the handle MessageList throws the arrival glow around.
						     It has to be the CARD and not the row: the row is as wide as the
						     scrollport, which clips a glow left and right and lets the next turn
						     paint over the bottom of it, leaving a bar along the top edge. -->
						<div
							class="message-bubble {isUser ? 'message-bubble-user' : 'message-bubble-assistant'}"
							data-message-card
						>
							{#if isPortraitStyle && !avatarsHidden}
								<div class="message-portrait">
									<MessageAvatar
										role={message.role}
										name={speakerName}
										imagePath={speakerImagePath}
										focus={speakerFocus}
										ordinal={avatarOrdinal}
										durationMs={generationDuration}
									/>
								</div>
							{/if}
							<div class="message-card-col">
							<MessageHeader role={message.role} name={speakerName} imagePath={speakerImagePath} focus={speakerFocus}>
								<MessageMeta
									name={speakerName}
									{isUser}
									timestamp={showTimestamps && !streamReplacement ? message.createdAt : null}
									model={showModelName && !streamReplacement ? message.model : null}
									provider={showModelName && !streamReplacement ? message.provider : null}
									streaming={streamReplacement}
								tokens={showTokenCount ? streamReplacement ? replacementTokens.value === null ? '… tok' : `~${replacementTokens.value} tok` : tokenLabel : null}
									ordinal={metaReadouts ? avatarOrdinal : null}
									durationMs={metaReadouts ? generationDuration : null}
									archived={archived && !streamReplacement}
									lorebook={loreTrace}
									onLorebook={openLore}
								/>
							</MessageHeader>
							{#if hasReasoning}
								<div class="message-thinking">
									<MessageReasoning
										thinking={liveThinking!}
										isStreaming={streamReplacement || streamTail != null}
										reasoningMs={streamReplacement ? null : message.reasoningMs}
										timing={streamReplacement || streamTail != null ? chatStore.visibleStreamPreview?.reasoningTiming : null}
									/>
								</div>
							{/if}

							{#if editorDraft}
								{const draft = $derived(editorDraft)}
								<div class="message-content message-content-editing">
									<MessageEditor
										initialContent={draft.original}
										draftContent={draft.content}
										focusOnMount={focusEditor}
										role={message.role}
										mode={draft.mode}
										onChange={(content) => { draft.content = content; }}
										onSave={handleEdit}
										onCancel={closeEditor}
									/>

								</div>
							{:else}
								<div class="message-content">
									{#if imageAttachments.length}
										<div class="message-attachments">
											{#each imageAttachments as path, i (path)}
												<button
													type="button"
													class="message-attachment"
													onclick={() => (viewerIndex = i)}
													title="View full size"
												>
													<img src={imageService.thumbnailUrl(path)} alt="Attachment" loading="lazy" />
												</button>
											{/each}
										</div>
									{/if}
									<!-- data-search-text is the find-in-chat scope hook (ChatSearchBar):
									     the story text and nothing else, so the meta row, toolbar and
									     token readouts can never produce a phantom hit.
									     The renderedHtml attachment rather than {@html}: it patches this subtree
									     instead of rebuilding it, which is what lets a folding panel
									     take a click while the reply is still arriving. -->
									<div class="prose message-prose" data-search-text {@attach fromAction(editOnDoublePress, () => ({
										enabled: generalSettingsStore.doubleClickToEdit && !messageStore.busy,
										onEdit: handleEditClick
									}))} {@attach fromAction(renderedHtml, () => bodyHtml)} {@attach fromAction(readAloudHighlight, () => ({
										key: `message:${message.chatId}:${message.id}`, version: bodyHtml,
										text: () => streamReplacement || streamTail != null ? '' : speechText
									}))}></div>
								</div>
							{/if}
							</div>
						</div>
					</div>
				</div>

				{#if !isEditing}
					<div class="message-toolbar-shell {isUser ? 'message-toolbar-shell-user' : 'message-toolbar-shell-assistant'}">
						<div class="message-toolbar">
							<div class="message-actions-slot">
								<MessageActions
									onEdit={handleEditClick}
									onDelete={handleDeleteClick}
									onCopy={handleCopy}
									onReadAloud={readAloudStore.available && !streamReplacement && streamTail == null ? handleReadAloud : undefined}
									readingBusy={readAloudStore.busy}
									onToggleBookmark={toggleBookmark}
									bookmarked={!!message.isBookmarked}
									{bookmarkBusy}
									onMemoryStart={() => memoryStore.setBoundary('start', message.id)}
									onMemoryEnd={() => memoryStore.setBoundary('end', message.id)}
									memoryStart={memoryStore.selection?.chatId === message.chatId && memoryStore.selection.startId === message.id}
									memoryEnd={memoryStore.selection?.chatId === message.chatId && memoryStore.selection.endId === message.id}
									memoryDisabled={!memoryStore.loaded || memoryStore.saving}
									onTogglePrompt={() => messageStore.setExcludedFromPrompt(message.id, !message.excludedFromPrompt)}
									excludedFromPrompt={!!message.excludedFromPrompt}
									onRegenerate={showRegenerate ? handleRegenerateClick : undefined}
									{showRegenerate}
									regenerateLabel="Regenerate response"
									onOpeningScene={showSwipes && canWriteOpening ? () => (openingDialogOpen = true) : undefined}
									openingSceneOpen={openingDialogOpen}
									disabled={messageStore.busy}
									onBranch={handleBranchClick}
									showBranch
								/>
							</div>
							{#if showSwipes}
								<div class="message-pager-slot">
									<SwipeNavigator current={versionIndex} total={versionCount} canGenerate={canGenerateSwipe} disabled={messageStore.busy} onNavigate={handleSwipeNavigate} />
								</div>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		</div>
	</div>
</article>

{#if deleteDialogMounted}
	{const action = $derived(confirmingLater ? 'with_descendants' : 'this_only')}
	{const holdMs = $derived(holdMsForBlast(confirmVersions))}
	{const canConfirm = $derived(confirmingLater || canDeleteThis)}
	<Dialog open={deleteDialogOpen} onClose={cancelDelete} onClosed={handleDeleteDialogClosed} title={deleteTitle} size="sm" placement="center" bare>
		<div class="delete-dialog-body panel-scroll" bind:this={deleteDialogBody}>
			{#if !canConfirm}
				<p class="delete-dialog-note">This message can only be deleted together with the messages that follow it.</p>
			{/if}
			{#if hasBelow || confirmingLater || savedVersions > 1}
				<p class="delete-dialog-note">This cannot be undone.</p>
			{/if}
			<div class="delete-confirm-actions">
				<Button variant="secondary" data-dialog-initial-focus onclick={cancelDelete}>Cancel</Button>
				{#if holdMs > 0}
					<HoldToConfirmButton {holdMs} shape="inline" disabled={!canConfirm} onconfirm={() => deleteTurn(action)}>Delete</HoldToConfirmButton>
				{:else}
					<Button variant="danger" disabled={!canConfirm} onclick={() => deleteTurn(action)}>Delete</Button>
				{/if}
				{#if hasBelow && !confirmingLater}
					<Button variant="secondary" class="col-span-2 !text-error" onclick={requestDeleteLater}>Delete this and later</Button>
				{/if}
			</div>
		</div>
	</Dialog>
{/if}

{#if !isEditing && showSwipes && canWriteOpening}
	<OpeningScenePopover
		open={openingDialogOpen}
		onClose={() => (openingDialogOpen = false)}
		onGenerate={handleGenerateOpening}
	/>
{/if}

<!-- Gated on having attachments at all, not on the viewer being open: the open/closed
     condition belongs to the component (see ImageLightbox), but a message with no
     attachment can never open it and shouldn't carry an instance per row. -->
{#if imageAttachments.length}
	<ImageLightbox
		images={imageAttachments}
		bind:index={viewerIndex}
		alt="Chat attachment"
		onClose={() => (viewerIndex = null)}
	/>
{/if}

<!-- Mounted only while open, unlike the lightbox above: a trace is a whole record, and every
     turn on screen carrying a parked copy of one would cost the transcript for a panel almost
     nobody has open. -->
{#if loreTrace && loreMounted}
	<Dialog open={loreOpen} onClose={() => (loreOpen = false)} onClosed={() => (loreMounted = false)}
		title="Lorebook scan" size="xl" placement="center">
		<div class="lore-scan">
			<LorebookTraceList trace={loreTrace} />
		</div>
	</Dialog>
{/if}

<style>
	/* The popups' one item surface; the lorebook page's tester keeps the list's own. */
	.lore-scan :global(.lt-row) {
		background: var(--color-bg-tertiary);
	}

	.message-memory-selected {
		background: color-mix(in srgb, var(--color-accent) 7%, transparent);
		box-shadow: inset 2px 0 0 var(--color-accent);
		border-radius: var(--radius-lg);
	}

	/* Everything shaped by Settings → Chat reads a --msg-* / --user-* var
	   here; the fallback in each is the shipped default, so the transcript paints
	   correctly before the theme store has stamped anything on <html>. */
	/* A row off screen is skipped by style, layout and paint, holding the height it last had
	   (`auto`) or an estimate until it has been on screen once. With the default window of
	   100 long turns, a relayout of the transcript (a resize, the sidebar, a font change) went
	   from ~40 ms to ~10 ms on a desktop. Scroll anchoring, left on in MessageList, keeps the
	   view still as estimates turn into real heights above it.
	   The containment this brings also clips paint to the row and makes it the containing block
	   of any fixed descendant: nothing drawn here may leave the row. Every dialog a message
	   opens (Dialog, ImageLightbox) is moved to <body>, and rings and shadows sit inside the
	   row's padding; a new popover anchored inside a turn must be portalled the same way. */
	.message-row {
		position: relative;
		padding: var(--msg-row-gap, clamp(0.45rem, 0.36rem + 0.42vw, 0.75rem))
			clamp(0.55rem, 0.4rem + 0.5vw, 0.95rem);
		content-visibility: auto;
		contain-intrinsic-size: auto 300px;
	}

	/* Darken the message, portrait and controls together without transparency. Apply the
	   filter to each visible surface so floating menus keep their viewport positioning.
	   Editing temporarily restores the whole message's readability. */
	.message-rail,
	.message-main > :global(.avatar-column),
	.message-actions-slot > :global(.message-actions) {
		transition: filter 160ms ease;
	}

	.message-archived:not(.message-editing) .message-rail,
	.message-archived:not(.message-editing) .message-main > :global(.avatar-column),
	.message-archived:not(.message-editing) .message-actions-slot > :global(.message-actions),
	.message-archived:not(.message-editing) .message-pager-slot {
		filter: brightness(var(--msg-hidden-brightness, 0.6));
	}

	/* The outline moved to the shell, so the ghost's dashed treatment follows it. */
	.message-archived :global(.message-bubble-shell)::before {
		border-style: dashed;
	}

	.message-inner {
		width: 100%;
		max-width: 100%;
		margin: 0 auto;
	}

	.message-main {
		width: 100%;
		display: flex;
		align-items: flex-start;
		gap: clamp(0.5rem, 0.42rem + 0.3vw, 0.78rem);
	}

	.message-main-user {
		flex-direction: row-reverse;
	}

	.message-main-assistant {
		flex-direction: row;
	}

	.message-body {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
	}

	.message-rail {
		width: 100%;
		display: flex;
	}

	.message-rail-user {
		justify-content: flex-end;
	}

	.message-rail-assistant {
		justify-content: flex-start;
	}

	.message-bubble-shell {
		position: relative;
		width: 100%;
	}

	/* The readable cap (--reading-measure, app.css) scales with the user's
	   chat-width knob so a wider column actually yields wider text instead of more
	   empty margin; the card-width knob then takes a fraction of whatever that
	   resolved to. */
	.message-bubble-shell-user,
	.message-bubble-shell-assistant {
		width: calc(
			min(94%, calc(var(--reading-measure) * var(--user-chat-width, 1))) *
				var(--user-bubble-width, 1)
		);
	}

	/* The card's border is transparent: it is here only to hold the box model. The
	   VISIBLE outline is drawn by .message-bubble-shell::before, above the card, so
	   it survives a style whose card must not clip its own content (Portraits, where
	   the sticky portrait needs overflow: visible). `background-clip: padding-box`
	   stops the translucent fill from painting under that transparent border, where
	   it would stack with the outline into a denser edge. */
	.message-bubble {
		position: relative;
		z-index: 1;
		border-radius: var(--msg-radius, calc(var(--radius-xl) + 0.14rem));
		border: var(--msg-border-width, 1px) solid transparent;
		background-clip: padding-box;
		box-shadow: var(--msg-shadow, var(--shadow-sm));
		overflow: hidden;
	}

	.message-bubble-user {
		background: var(--color-user-bubble);
		border-top-right-radius: var(--msg-radius-notch, 0.58rem);
	}

	.message-bubble-assistant {
		background: var(--color-assistant-bubble);
		border-top-left-radius: var(--msg-radius-notch, 0.58rem);
	}

	/* The card outline, on the shell so it paints above the card's own content. */
	.message-bubble-shell::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 2;
		pointer-events: none;
		border: var(--msg-border-width, 1px) solid
			var(--msg-border-color, color-mix(in srgb, var(--color-border-subtle) 88%, transparent));
		border-radius: var(--msg-radius, calc(var(--radius-xl) + 0.14rem));
	}

	.message-bubble-shell-user::before {
		border-top-right-radius: var(--msg-radius-notch, 0.58rem);
	}

	.message-bubble-shell-assistant::before {
		border-top-left-radius: var(--msg-radius-notch, 0.58rem);
	}

	/* Vertical rhythm around the diagnostics bar: the gap above (meta's 0.18rem
	   bottom padding + 0.35rem here) matches the gap below (0.3rem here + the
	   content's 0.24rem top padding). */
	.message-thinking {
		padding: 0.35rem var(--msg-pad-x, 0.98rem) 0.3rem;
	}

	.message-content {
		padding: 0.24rem var(--msg-pad-x, 0.98rem) var(--msg-pad-bottom, 0.95rem);
	}

	.message-content-editing {
		padding-top: 0.45rem;
	}

	.message-attachments {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
		margin-bottom: 0.5rem;
	}

	.message-attachment {
		display: block;
		width: 8.5rem;
		max-width: 40%;
		padding: 0;
		border: 1px solid color-mix(in srgb, var(--color-border-subtle) 70%, transparent);
		border-radius: var(--radius-md);
		overflow: hidden;
		cursor: zoom-in;
		background: color-mix(in srgb, var(--color-bg-tertiary) 50%, transparent);
	}

	.message-attachment img {
		display: block;
		width: 100%;
		height: auto;
	}

	.message-prose {
		font-size: calc(clamp(0.95rem, 0.91rem + 0.16vw, 1.03rem) * var(--user-font-scale, 1));
		font-weight: var(--theme-font-body-weight);
		line-height: var(--user-line-height, 1.72);
	}

	.message-bubble-user .message-prose {
		line-height: calc(var(--user-line-height, 1.72) - 0.08);
	}

	.message-prose :global(p) {
		margin: 0 0 var(--user-paragraph-spacing, 1em);
	}

	.message-prose :global(p:last-child) {
		margin-bottom: 0;
	}

	.message-prose :global(h1),
	.message-prose :global(h2),
	.message-prose :global(h3),
	.message-prose :global(h4) {
		font-family: var(--font-ui);
		letter-spacing: 0.01em;
		margin-top: 1.15em;
		margin-bottom: 0.55em;
	}

	.message-prose :global(blockquote) {
		margin: 1.05rem 0;
		padding: 0.2rem 0 0.2rem 0.92rem;
		border-left-width: 2px;
	}

	.message-prose :global(ul),
	.message-prose :global(ol) {
		margin: 0.86em 0;
		padding-left: 1.34em;
	}

	.message-prose :global(li + li) {
		margin-top: 0.26em;
	}

	.message-prose :global(pre) {
		margin: 1.05em 0;
	}

	/* Quiet footnote line: one slim in-flow row under the bubble. The swipe pager
	   and token count are always-visible faint footnotes; the action icons share
	   the same line and only fade in on hover. In-flow, so it can never sit on
	   message text, and at ~1.5rem it costs half the old pill toolbar. */
	.message-toolbar-shell {
		margin-top: 0.2rem;
		display: flex;
		/* Anchor for the delete and regenerate menus. It has to be the shell and
		   not the actions slot: the shell spans the whole message column, while
		   the slot is a small box that slides along the toolbar as the swipe
		   pager comes and goes. A menu pinned to the slot's edge therefore hangs
		   off the screen on a narrow viewport, in whichever direction the slot
		   happens to be nearest -- which is what this anchor exists to stop. */
		position: relative;
	}

	.message-toolbar-shell-user {
		justify-content: flex-end;
	}

	.message-toolbar-shell-assistant {
		justify-content: flex-start;
	}

	.message-toolbar {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		max-width: 100%;
	}

	/* Actions and swipes stay visible at every viewport size. */
	.message-actions-slot {
		min-width: 0;
		max-width: 100%;
	}

	.message-pager-slot {
		display: flex;
		flex-shrink: 0;
		margin-left: auto;
		gap: 0.25rem;
		transition: filter 160ms ease;
	}

	@media (pointer: coarse) {
		.message-toolbar {
			gap: 0.35rem;
		}

		.message-pager-slot {
			gap: 0.18rem;
		}
	}

	.delete-dialog-body {
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.875rem 1.25rem 1.25rem;
		scrollbar-gutter: auto;
	}

	.delete-confirm-actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.625rem;
		max-width: 16rem;
		margin-inline: auto;
	}

	.delete-dialog-note {
		color: var(--color-text-muted);
		font-size: 0.75rem;
		text-align: center;
		margin-bottom: 0.875rem;
	}

	@media (max-width: 900px) {
		.message-row {
			padding-inline: 0.45rem;
		}

		.message-main {
			gap: 0.42rem;
		}

		.message-bubble-shell-user,
		.message-bubble-shell-assistant {
			width: 100%;
		}

		.message-thinking,
		.message-content {
			padding-inline: min(0.86rem, var(--msg-pad-x, 0.98rem));
		}

	}

	/* ===== Chat style: Flat =====
	   Bubbles exactly (same cards, same per-role colors) with both speakers down
	   the left. Everything below is just the user turn giving up its mirroring;
	   nothing about the card itself changes, which is why every knob on the Chat
	   Layout page applies here the same way it does to Bubbles. */
	:global([data-chat-style='flat']) .message-main-user {
		flex-direction: row;
	}

	:global([data-chat-style='flat']) .message-rail-user {
		justify-content: flex-start;
	}

	/* The tight notch follows the portrait to the left edge: it marks the speaker's
	   side of the card, and in this style the speaker is always on the left. */
	:global([data-chat-style='flat']) .message-bubble-shell-user::before {
		border-top-right-radius: var(--msg-radius, calc(var(--radius-xl) + 0.14rem));
		border-top-left-radius: var(--msg-radius-notch, 0.58rem);
	}

	:global([data-chat-style='flat']) .message-bubble-user {
		border-top-right-radius: var(--msg-radius, calc(var(--radius-xl) + 0.14rem));
		border-top-left-radius: var(--msg-radius-notch, 0.58rem);
	}

	/* Left-packed line: footnotes hug the left edge, actions take the inner end. */
	:global([data-chat-style='flat']) .message-toolbar-shell-user {
		justify-content: flex-start;
	}

	/* ===== Chat style: Portraits =====
	   Forum-log look: every turn is a full-width flat card, both roles aligned
	   left. The card is a two-column flex row: the portrait is the left column,
	   fading into the card on its right/bottom edges; the speaker header,
	   diagnostics and prose live in .message-card-col beside it. The portrait is
	   sticky against the chat scrollport: it pins to the top while the card
	   scrolls past and rides down until the card's bottom edge catches it.
	   The data-chat-style attribute is stamped on <html> by the theme store. */
	.message-portrait {
		flex: 0 0 calc(clamp(5rem, 4rem + 3.5vw, 8.75rem) * var(--avatar-scale, 1));
		position: sticky;
		top: 0;
		margin-right: 0.2rem;
		/* Breathing room under the portrait when the message is short; also stops
		   the sticky ride just short of the card's bottom edge. */
		margin-bottom: 1.8rem;
	}

	:global([data-chat-style='portrait']) .message-card-col {
		flex: 1;
		min-width: 0;
	}

	:global([data-chat-style='portrait']) .message-main-user {
		flex-direction: row;
	}

	:global([data-chat-style='portrait']) .message-rail-user {
		justify-content: flex-start;
	}

	:global([data-chat-style='portrait']) .message-bubble-shell-user,
	:global([data-chat-style='portrait']) .message-bubble-shell-assistant {
		width: 100%;
	}

	:global([data-chat-style='portrait']) .message-bubble {
		border-radius: var(--msg-radius-card, var(--radius-lg));
		display: flex;
		align-items: flex-start;
		/* Sticky is inert inside any clipping ancestor, so the card must not clip.
		   The portrait's own top-left radius covers the exposed corner. */
		overflow: visible;
	}

	:global([data-chat-style='portrait']) .message-bubble-shell::before {
		border-radius: var(--msg-radius-card, var(--radius-lg));
	}

	/* Left-packed line: footnotes hug the left edge, actions take the inner end. */
	:global([data-chat-style='portrait']) .message-toolbar-shell-user {
		justify-content: flex-start;
	}

	:global([data-chat-style='portrait']) .message-toolbar {
		justify-content: flex-start;
	}

	/* ===== Chat style: Byline =====
	   Full-width cards with a small-caps speaker header and optional compact portrait.
	   Fill, outline, shadow and padding use the shared card settings. */
	:global([data-chat-style='byline']) .message-main-user {
		flex-direction: row;
	}

	:global([data-chat-style='byline']) .message-rail-user {
		justify-content: flex-start;
	}

	:global([data-chat-style='byline']) .message-bubble-shell-user,
	:global([data-chat-style='byline']) .message-bubble-shell-assistant {
		width: 100%;
	}

	:global([data-chat-style='byline']) .message-bubble,
	:global([data-chat-style='byline']) .message-bubble-shell::before {
		border-radius: var(--msg-radius-card, var(--radius-lg));
	}

	/* Left-packed line: footnotes hug the left edge, actions take the inner end. */
	:global([data-chat-style='byline']) .message-toolbar-shell-user {
		justify-content: flex-start;
	}

	:global([data-chat-style='byline']) .message-toolbar {
		justify-content: flex-start;
	}

	/* ===== The message cursor =====
	   Where the keyboard is in the story. It rides the shell's ring rather than a ring of its
	   own, which is what makes it work in every chat style at once and keeps the card's
	   geometry identical whether or not the cursor is on it.

	   The cursor treatment follows the style blocks so the outline keeps each style's
	   card geometry, including Byline's full-width, evenly rounded card. */
	.message-row-cursor .message-bubble-shell::before {
		display: block;
		border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
	}

	/* Brighter while the keyboard is actually ON the turn. Dimmed, the ring is a mark saying
	   where Alt+↑ comes back to, which is a different claim from "your keys land here" and
	   must not read as the same one. */
	.message-row-cursor:focus .message-bubble-shell::before {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 38%, transparent);
	}

	/* The row is as wide as the scrollport, so the browser's own ring around it would draw a
	   rectangle across the whole column with the card floating somewhere inside. The ring
	   above IS this row's focus ring, drawn where the turn actually is. */
	.message-row:focus {
		outline: none;
	}
</style>
