<script lang="ts">
	import { onDestroy } from 'svelte';
	import MessageList from './MessageList.svelte';
	import ResponseVersionsDialog from './ResponseVersionsDialog.svelte';
	import RecoveredResponsesDialog from './RecoveredResponsesDialog.svelte';
	import { recoveredGenerations } from '#lib/stores/recoveredGenerations.svelte.ts';
	import { onSync, onReconnect } from '#lib/services/transport.ts';
	import SceneDraftDialog from '#lib/components/memory/SceneDraftDialog.svelte';
	import MemoryReminder from '#lib/components/memory/MemoryReminder.svelte';
	import InputArea from './InputArea.svelte';
	import ChatHeader from './ChatHeader.svelte';
	import RetryNotice from './RetryNotice.svelte';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import PortraitViewer from './PortraitViewer.svelte';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { generalSettingsStore } from '#lib/stores/general-settings.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import Icon from '#lib/components/ui/Icon.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import GenerationDots from '#lib/components/ui/GenerationDots.svelte';
	import type { MessageAttachment } from '#lib/types/chat.ts';

	let chatState = $derived(chatStore.currentChatState);
	// A background refresh keeps its loaded chat. Only navigation gets a loading screen.
	let opening = $derived(chatStore.openingChatId !== null ||
		(chatStore.activeChatId !== null && chatState?.chat.id !== chatStore.activeChatId));
	// Everything the transcript paints comes off the VISIBLE stream, so a reply still
	// arriving in a chat the reader has left cannot spill its tokens into this one.
	let stream = $derived(chatStore.visibleStreamPreview);
	let isStreaming = $derived(stream !== null);
	let streamingContent = $derived(stream?.content ?? '');
	let streamingThinking = $derived(stream?.thinking ?? '');
	let continuingMessageId = $derived(stream?.continuingMessageId ?? null);
	let replacingMessageId = $derived(stream?.replacingMessageId ?? null);
	let openingSceneStream = $derived(stream?.openingScene ?? false);
	// A reply being written for this chat that this page never started: after a reload (the
	// ordinary way a phone comes back), or from another device. It has no stream here to
	// paint, but the chat is genuinely busy and its Stop has to work.
	let liveElsewhere = $derived(chatStore.visibleLiveElsewhere);
	// The composer asks the app instead: a generation running anywhere holds the one abort
	// controller, so this chat offers Stop rather than a Send that would race it. That flag
	// counts the foreign reply above, so this is still the whole busy state.
	let busy = $derived(messageStore.isStreaming);
	let activePath = $derived(chatState?.activePath ?? []);
	let allMessages = $derived(chatState?.allMessages ?? []);
	$effect(() => recoveredGenerations.setChat(chatStore.activeChatId));
	const stopRecoverySync = onSync(scope => { if (scope === 'messages') void recoveredGenerations.refresh(); });
	const stopRecoveryReconnect = onReconnect(() => { void recoveredGenerations.refresh(); });
	onDestroy(() => { stopRecoverySync(); stopRecoveryReconnect(); recoveredGenerations.setChat(null); });

	// Chats are only born from the New chat flow (character + persona picked
	// through the Library), so this hands off to it rather than creating anything here.
	function handleNewChat() {
		uiStore.startNewChat();
	}

	function handleSendMessage(content: string, attachments?: MessageAttachment[], onCommit?: () => void) {
		if (!chatState) return;
		messageStore.sendMessage(content, attachments, onCommit, { generateReply: !generalSettingsStore.sendWithoutReply });
	}

	function handleCancelGeneration() {
		messageStore.cancelGeneration();
	}

	function handleInsertDummy(role: 'user' | 'assistant') {
		if (!chatState) return;
		messageStore.insertDummyMessage(role);
	}

	// ⌘/Ctrl+Enter and `/retry`, both landing on the last reply's own Retry → "Replace current".
	// No try/catch here on purpose: unlike continueMessage, retryMessageResponse already toasts
	// its own failures, so wrapping it would double every error message.
	function handleRegenerateLast() {
		if (!chatState) return;
		messageStore.regenerateLastResponse('replace');
	}

	// The same call with the non-destructive action: keep what is there and add a version to
	// swipe between. Reached only by `/swipe`, since the transcript's own Retry button already
	// offers both rows on the turn itself.
	function handleSwipeLast() {
		if (!chatState) return;
		messageStore.regenerateLastResponse('add_variant');
	}

	// Same shape as the opening-scene call site: the store's guard errors (engine off,
	// vanished target) surface as toasts instead of unhandled rejections.
	async function handleContinue() {
		if (!chatState) return;
		try {
			await messageStore.continueMessage();
		} catch (error) {
			toastStore.failed('continue the reply', error);
		}
	}

	// The centered column leaves empty margins on wide screens. When a side dock is
	// open it covers its margin and eats the wheel itself; when it's closed the margin
	// is dead space and the wheel never reaches the scroller. Forward it manually so
	// the reader can scroll the story from anywhere. (Over the column the native
	// scroller already handles it; while an overlay hides the chat the margins go
	// pointer-events-inert, so this only fires over genuinely empty margin.)
	let scrollEl = $state<HTMLDivElement>();

	// Feel has to match scrolling over the column exactly. The column glides because the
	// scroller carries CSS `scroll-behavior: smooth`; reading its live scrollTop back
	// mid-glide and adding a notch only ever nudges the target one step ahead, which
	// crawls. So we hold our OWN target that races ahead of the still-animating position
	// and write it to scrollTop. The same CSS animator then glides to it, identical to
	// the column. The target resets to the live position once the gesture goes idle, so a
	// native scroll in between can't make the next notch jump.
	let wheelTarget: number | null = null;
	let wheelIdle: ReturnType<typeof setTimeout> | undefined;

	// `.chat-content` wraps the composer as well as the transcript, and the forward below
	// preventDefaults, so a scrollable box under the pointer that ISN'T the message scroller
	// (the textarea once the draft outgrows its 200px cap, the persona popover's list) would
	// never scroll itself: the story would scroll under it instead. Walk up to the margin
	// element and let any real scroller on the way keep its own wheel. The walk only ever runs
	// over the composer: over the transcript the `contains` check above returns first, and over
	// the margin the target IS the stop element, so the loop never enters.
	function consumesWheel(e: WheelEvent): boolean {
		let el = e.target instanceof Element ? e.target : null;
		while (el && el !== e.currentTarget) {
			if (el.scrollHeight > el.clientHeight) {
				const overflowY = getComputedStyle(el).overflowY;
				// A textarea scrolls its own overflow whatever the UA sheet computes to.
				if (el instanceof HTMLTextAreaElement || overflowY === 'auto' || overflowY === 'scroll') {
					return true;
				}
			}
			el = el.parentElement;
		}
		return false;
	}

	function handleMarginWheel(e: WheelEvent) {
		if (!scrollEl || scrollEl.contains(e.target as Node)) return;
		if (consumesWheel(e)) return;
		e.preventDefault();
		const max = scrollEl.scrollHeight - scrollEl.clientHeight;
		if (wheelTarget === null) wheelTarget = scrollEl.scrollTop;
		const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scrollEl.clientHeight : 1;
		wheelTarget = Math.max(0, Math.min(max, wheelTarget + e.deltaY * factor));
		scrollEl.scrollTop = wheelTarget;
		clearTimeout(wheelIdle);
		wheelIdle = setTimeout(() => (wheelTarget = null), 150);
	}

	/** Keep the absolute wheel target aligned when the transcript shifts its rendered window. */
	function handleContentShift(delta: number) {
		if (wheelTarget !== null) wheelTarget += delta;
	}

	// The touch layout floats the composer over the transcript; the transcript keeps the
	// composer's measured height free at its end.
	let floatingComposer = $derived(!viewport.desktopLayout);
	let inputPaneHeight = $state(0);
</script>

<MemoryReminder />

<div class="chat-shell">
	{#if opening}
		<div class="chat-empty-wrap chat-loading-overlay" role="status">
			<div class="chat-loading">
				<p>Loading chat…</p>
				<GenerationDots label="Loading chat" />
			</div>
		</div>
	{/if}
	{#if chatState}
		<!-- The touch layout gives the chat a header of its own (ChatHeader). The desktop keeps
		     its navigation in the rail and the chat's actions in the composer. -->
		{#if !viewport.desktopLayout}
			<ChatHeader />
		{/if}
		<!-- Preserve layout under loading so the arriving transcript can measure and scroll to its end. -->
		<div class={['chat-content', { 'is-opening': opening }]} inert={opening} onwheel={handleMarginWheel}>
			<div class={['chat-center-shell', { 'floating-composer': floatingComposer }]} style:--composer-room={floatingComposer ? `${inputPaneHeight}px` : null}>
				<div class="chat-message-pane">
					<MessageList bind:scrollEl messages={activePath} {allMessages} {isStreaming} {streamingContent} {streamingThinking} {continuingMessageId} {replacingMessageId} {openingSceneStream} onContentShift={handleContentShift} />
				</div>

				<div class="chat-input-pane" bind:clientHeight={inputPaneHeight}>
					{#if recoveredGenerations.entries.length}
						<div class="recovery-notice" role="status"><span>{recoveredGenerations.entries.length} saved response{recoveredGenerations.entries.length === 1 ? '' : 's'} ready for recovery</span><Button variant="ghost" size="sm" onclick={() => recoveredGenerations.open = true}>Review saved text</Button></div>
					{/if}
					<RetryNotice />
					<InputArea
						onSend={handleSendMessage}
						onCancel={handleCancelGeneration}
						onInsertDummy={handleInsertDummy}
						onContinue={handleContinue}
						onRegenerateLast={handleRegenerateLast}
						onSwipeLast={handleSwipeLast}
						isStreaming={busy}
						generatingSince={liveElsewhere?.startedAt ?? null}
					/>
				</div>
			</div>
		</div>
	<!-- Never under Home: Home is where a closed chat lands, so this card is only ever
	     meant for a chat area with nothing over it, and leaving it out keeps it from
	     flashing through on the way back to Home. -->
	{:else if !opening && !uiStore.welcomeOpen}
		<div class="chat-empty-wrap">
			<EmptyState icon="bookOpen" title="No chat open">
				Pick a character and a persona, and the story starts from their first
				message.
				{#snippet actions()}
					<Button variant="primary" size="sm" onclick={handleNewChat}>
						<Icon name="plus" class="w-4 h-4" />
						New chat
					</Button>
				{/snippet}
			</EmptyState>
		</div>
	{/if}

	<PortraitViewer />
</div>

<SceneDraftDialog />
<ResponseVersionsDialog />
<RecoveredResponsesDialog />

<style>
	.recovery-notice { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.4rem; margin:.4rem .7rem; padding:.4rem .6rem; font-size:.75rem; color:var(--color-text-secondary); border:1px solid var(--color-border); border-radius:var(--radius-md); background:var(--color-bg-secondary); }
	.chat-shell {
		position: relative;
		height: 100%;
		display: flex;
		flex-direction: column;
		/* Transparent so the workspace background shows through. The chat
		   column's own surfaces (center shell, bubbles) provide the readable backing. */
		background: transparent;
	}

	.chat-content {
		position: relative;
		display: flex;
		justify-content: center;
		flex: 1;
		min-height: 0;
		padding: 0 1rem;
	}

	.chat-content.is-opening {
		visibility: hidden;
	}

	.chat-loading-overlay {
		position: absolute;
		inset: 0;
		z-index: 1;
	}

	.chat-loading {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.75rem;
		font-family: var(--font-ui);
		font-size: 0.875rem;
		color: var(--color-text-secondary);
	}

	.chat-loading p {
		margin: 0;
	}

	.chat-center-shell {
		position: relative;
		/* Own stacking context so the ::before backing can sit at z-index -1 without
		   slipping behind the workspace layers. */
		isolation: isolate;
		width: 100%;
		max-width: var(--chat-col-max);
		min-width: 0;
		min-height: 0;
		display: grid;
		grid-template-rows: minmax(0, 1fr) auto;
	}

	/* The column's tint lives on a pseudo-element whose vertical edges feather out
	   instead of ending in a hard 1px border, so the chat melts into whatever the
	   workspace shows behind it. The ramp is eased (smoothstep-ish stops), since a
	   plain two-stop gradient reads as visible band edges where the ramp starts and
	   stops.
	   **The element is grown by the feather on each side so the ramp lives in the
	   MARGIN, not on the content.** The mask goes solid at exactly --chat-feather-*
	   from the element's edge, so an element sized to the column would spend that
	   distance fading across the column's own left and right extremities, which is
	   where the portrait rail and the composer's shoulders sit, leaving them backed
	   by nothing. Grow it and the solid region lands exactly on the content while
	   the melt happens over empty workspace. A side with a dock glued to it has no
	   empty workspace left, so Workspace zeroes that side's feather and this box
	   stops dead at the panel's border. See there for why tucking the ramp under
	   a translucent panel instead does not work.
	   Keep this gradient identical to the welcome copy in Workspace.svelte. */
	.chat-center-shell::before {
		content: '';
		position: absolute;
		inset: 0;
		left: calc(-1 * var(--chat-feather-left));
		right: calc(-1 * var(--chat-feather-right));
		z-index: -1;
		pointer-events: none;
		/* The palette's own surface tone, opaque, faded by the Column shade strength.
		   The opacity carries BOTH layers on purpose: the grain below exists only to
		   dither this tint's alpha ramp, so it has to vanish with it (theme store). */
		background: var(--theme-column-shade, #1c1718);
		/* Grain over the tint so the low-delta alpha ramp doesn't band (app.css). */
		background-image: var(--chat-col-noise);
		opacity: var(--theme-column-shade-opacity, 0);
		-webkit-mask-image: linear-gradient(
			to right,
			transparent,
			rgb(0 0 0 / 0.16) calc(var(--chat-feather-left) * 0.25),
			rgb(0 0 0 / 0.5) calc(var(--chat-feather-left) * 0.5),
			rgb(0 0 0 / 0.84) calc(var(--chat-feather-left) * 0.75),
			#000 var(--chat-feather-left),
			#000 calc(100% - var(--chat-feather-right)),
			rgb(0 0 0 / 0.84) calc(100% - var(--chat-feather-right) * 0.75),
			rgb(0 0 0 / 0.5) calc(100% - var(--chat-feather-right) * 0.5),
			rgb(0 0 0 / 0.16) calc(100% - var(--chat-feather-right) * 0.25),
			transparent
		);
		mask-image: linear-gradient(
			to right,
			transparent,
			rgb(0 0 0 / 0.16) calc(var(--chat-feather-left) * 0.25),
			rgb(0 0 0 / 0.5) calc(var(--chat-feather-left) * 0.5),
			rgb(0 0 0 / 0.84) calc(var(--chat-feather-left) * 0.75),
			#000 var(--chat-feather-left),
			#000 calc(100% - var(--chat-feather-right)),
			rgb(0 0 0 / 0.84) calc(100% - var(--chat-feather-right) * 0.75),
			rgb(0 0 0 / 0.5) calc(100% - var(--chat-feather-right) * 0.5),
			rgb(0 0 0 / 0.16) calc(100% - var(--chat-feather-right) * 0.25),
			transparent
		);
	}

	.chat-message-pane {
		grid-row: 1;
		/* Explicit, so the floating composer can share this cell (see .floating-composer):
		   an item placed only by row would be moved to a free column instead. */
		grid-column: 1;
		min-width: 0;
		min-height: 0;
		display: flex;
	}

	.chat-input-pane {
		grid-row: 2;
		min-width: 0;
	}

	/* Touch layout: the composer floats over the bottom of the transcript instead of
	   standing in a strip of its own. The story scrolls under it, and the transcript ends
	   --composer-room further down so its last line can still be read above the box. The
	   pane itself lets taps through; only the box and what sits on it take them. */
	.floating-composer .chat-input-pane {
		/* Both the row AND the column, here and on the transcript: placed by row alone, grid
		   auto-placement finds the cell taken and opens a second column, which squeezed the
		   story into half the screen with the box in the other half. */
		grid-row: 1;
		grid-column: 1;
		align-self: end;
		z-index: 2;
		pointer-events: none;
	}

	.floating-composer .recovery-notice {
		pointer-events: auto;
	}

	@media (max-width: 1500px) {
		.chat-content {
			padding: 0;
		}
	}

	.chat-empty-wrap {
		flex: 1;
		display: grid;
		place-items: center;
		padding: 1rem;
	}

</style>
