<script lang="ts">
	/**
	 * The open chat's header in the touch layout: the chat-area tools, then who the story is
	 * with and what it is played as and on, centred, then the chat's own actions under ⋮.
	 *
	 * The title doubles as the Chat Setup trigger, opening that panel as a popup, so the
	 * persona and model are read and changed from the same place. The ⋮ menu holds what acts
	 * on the conversation rather than on the next message; the draft's own tools (spellcheck)
	 * stay with the composer. Every row runs the same action the composer's Chat actions menu
	 * runs (chat-actions.ts).
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import ChatAvatars from '#lib/components/sidebar/ChatAvatars.svelte';
	import ChatSetupChip from './ChatSetupChip.svelte';
	import { portraitViewerStore } from '#lib/stores/portraitViewer.svelte.ts';
	import ChatBookmarksDialog from './ChatBookmarksDialog.svelte';
	import ChatPersonaDialog from './ChatPersonaDialog.svelte';
	import CharacterDetailDialog from '#lib/components/library/CharacterDetailDialog.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import ToolsDialog from '#lib/components/layout/ToolsDialog.svelte';
	import { menuMotion } from '#lib/components/ui/menu-motion.ts';
	import { toolOpen, toolsNeedLook } from '#lib/components/layout/nav-actions.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { chatCastStore } from '#lib/stores/chatCast.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { canPinChatShortcut } from '#lib/services/android-client.ts';
	import { findInChat, openCharacterChats, pinOpenChatShortcut, startChatWithCharacter } from './chat-actions.ts';

	let chat = $derived(chatStore.activeChat);
	let cast = $derived(chat ? chatCastStore.charactersForChat(chat.id) : []);
	let lead = $derived(cast[0]);
	// A one-character story is named for its character, which is what a reader looks for;
	// a group story keeps its own title, since no one face speaks for it.
	let title = $derived(cast.length === 1 ? cast[0].name : (chat?.title ?? ''));
	let characterEntry = $derived.by(() => {
		const id = chat?.characterId;
		return id ? characterLibraryStore.entries.find((e) => e.id === id && e.type === 'character') ?? null : null;
	});
	let currentPersonaId = $derived(
		(chatStore.currentChatState?.allMessages ?? []).find((m) => m.role === 'user')?.personaId ?? null
	);

	let menuOpen = $state(false);
	let toolsOpen = $state(false);
	let bookmarksOpen = $state(false);
	let personaDialogOpen = $state(false);
	let detailOpen = $state(false);
	let shortcutBusy = $state(false);
	let menuWrap = $state<HTMLDivElement | null>(null);

	type Row = { label: string; icon: IconName; run: () => void; disabled?: boolean; title?: string };

	let rows = $derived<Row[][]>([
		[
			{ label: 'Chats', icon: 'chat', title: "Browse and search this character's chats", run: openCharacterChats },
			{
				label: 'New chat', icon: 'plus', disabled: !characterEntry,
				title: characterEntry ? undefined : "This story's character is gone from the library",
				run: () => startChatWithCharacter(characterEntry?.id)
			},
			{
				label: 'View character', icon: 'user', disabled: !characterEntry,
				title: characterEntry ? undefined : "This story's character is gone from the library",
				run: () => (detailOpen = true)
			},
			{ label: 'Bookmarks', icon: 'star', run: () => (bookmarksOpen = true) },
			...(canPinChatShortcut()
				? [{
					label: 'Add to home screen', icon: 'pin' as IconName, disabled: shortcutBusy,
					run: async () => { shortcutBusy = true; try { await pinOpenChatShortcut(); } finally { shortcutBusy = false; } }
				}]
				: [])
		],
		[
			{ label: 'Insert user message', icon: 'user', run: () => messageStore.insertDummyMessage('user') },
			{ label: 'Insert LLM message', icon: 'sparkles', run: () => messageStore.insertDummyMessage('assistant') }
		],
		[
			{
				label: 'Relabel your messages…', icon: 'tag',
				title: 'Show every message you have sent in this chat as a different persona',
				run: () => (personaDialogOpen = true)
			}
		]
	]);

	function pick(row: Row) {
		menuOpen = false;
		row.run();
	}

	function handlePointerDown(event: PointerEvent) {
		if (menuOpen && menuWrap && !menuWrap.contains(event.target as Node)) menuOpen = false;
	}

	function handleKeydown(event: KeyboardEvent) {
		if (!menuOpen || event.key !== 'Escape' || event.defaultPrevented) return;
		// Consumed, per the shell Esc contract: the menu closes and nothing under it does.
		event.preventDefault();
		menuOpen = false;
	}

	// A chat switching under an open menu would offer the old chat's actions on the new one.
	$effect(() => {
		void chatStore.activeChatId;
		menuOpen = false;
		bookmarksOpen = false;
		personaDialogOpen = false;
		detailOpen = false;
	});
</script>

<svelte:window onpointerdown={handlePointerDown} onkeydown={handleKeydown} />

{#if chat}
	<header class="chat-header">
		<!-- Tools: the chat-area panels, used mid-story, so on the chat itself rather than
		     behind the bottom bar, which the chat leaves out. -->
		<button
			type="button"
			class={['chat-header-btn chat-header-tools', { 'is-open': toolsOpen || toolOpen() }]}
			onclick={() => (toolsOpen = true)}
			aria-label="Tools"
			title="Tools"
			aria-haspopup="dialog"
			aria-expanded={toolsOpen}
		>
			<Icon name="grid" class="w-5 h-5" />
			{#if toolsNeedLook()}<span class="chat-header-dot" aria-hidden="true"></span>{/if}
		</button>

		<!-- The story, centred on the screen. The name is centred on the line under it, and the faces hang beside the name without pushing it off that centre. -->
		<div class="chat-header-story">
			<!-- The faces open the lead's full portrait, as a message's avatar does. -->
			{#if cast.length}
				{#if lead?.imageUrl}
					<button
						type="button"
						class="chat-header-faces chat-header-faces-btn"
						onclick={() => lead?.imageUrl && portraitViewerStore.toggle(lead.imageUrl, lead.name)}
						aria-label={`View ${lead.name}'s portrait`}
						title={`View ${lead.name}'s portrait`}
					>
						<ChatAvatars members={cast} size={20} max={2} />
					</button>
				{:else}
					<span class="chat-header-faces"><ChatAvatars members={cast} size={20} max={2} /></span>
				{/if}
			{/if}

			<ChatSetupChip touch>
				{#snippet trigger({ open, toggle, personaName, modelName })}
					<button
						type="button"
						class="chat-header-title chat-header-name"
						onclick={toggle}
						aria-haspopup="dialog"
						aria-expanded={open}
						aria-label={`${title}. Chat Setup: playing as ${personaName} on ${modelName}`}
					>
						{title}
					</button>
					<!-- The same door, under the name: one stop for the keyboard and a screen reader. -->
					<button type="button" class="chat-header-title chat-header-setup" onclick={toggle} tabindex="-1" aria-hidden="true">
						<span class="chat-header-setup-text">as {personaName} · {modelName}</span>
						<Icon name="chevronDown" class="w-3.5 h-3.5 shrink-0" />
					</button>
				{/snippet}
			</ChatSetupChip>
		</div>

		<button type="button" class="chat-header-btn" onclick={findInChat} aria-label="Find in chat" title="Find in chat">
			<!-- Smaller box: the glass fills more of it than its neighbours' glyphs do. -->
			<Icon name="search" class="w-[1.125rem] h-[1.125rem]" />
		</button>

		<div class="chat-header-menu" bind:this={menuWrap}>
			<button
				type="button"
				class={['chat-header-btn', { 'is-open': menuOpen }]}
				onclick={() => (menuOpen = !menuOpen)}
				aria-label="Chat menu"
				title="Chat menu"
				aria-haspopup="menu"
				aria-expanded={menuOpen}
			>
				<Icon name="dotsVertical" class="w-5 h-5" />
			</button>
			{#if menuOpen}
				<div transition:menuMotion class="chat-header-dropdown surface-float" role="menu" aria-label="Chat menu">
					{#each rows as group, groupIndex (groupIndex)}
						{#if groupIndex > 0}<div class="chat-header-sep" role="separator"></div>{/if}
						{#each group as row (row.label)}
							<button
								type="button"
								role="menuitem"
								class="chat-header-item"
								disabled={row.disabled}
								title={row.title}
								onclick={() => pick(row)}
							>
								<Icon name={row.icon} class="w-4 h-4 shrink-0" />
								{row.label}
							</button>
						{/each}
					{/each}
				</div>
			{/if}
		</div>
	</header>

	<ToolsDialog open={toolsOpen} onClose={() => (toolsOpen = false)} />

	{#key chat.id}
		<ChatBookmarksDialog chatId={chat.id} open={bookmarksOpen} onClose={() => (bookmarksOpen = false)} />
	{/key}
	<ChatPersonaDialog
		open={personaDialogOpen}
		onClose={() => (personaDialogOpen = false)}
		chatId={chat.id}
		{currentPersonaId}
	/>
	{#if detailOpen && characterEntry}
		<CharacterDetailDialog
			entry={characterEntry}
			onClose={() => (detailOpen = false)}
			onNewChat={(id) => { detailOpen = false; startChatWithCharacter(id); }}
			onEdit={(id) => { detailOpen = false; uiStore.openLibraryEntry(id, 'character', () => lorebookStore.flush()); }}
		/>
	{/if}
{/if}

<style>
	.chat-header {
		position: relative;
		z-index: 20;
		/* Nothing in the header scrolls: a press that drifts on it is a press, not a pan the
		   browser cancels it for (seen on the phone, on the Chat Setup title). */
		touch-action: none;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 3.5rem;
		padding: 0.25rem;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-bg-primary);
		font-family: var(--font-ui);
	}

	.chat-header-tools {
		position: relative;
	}

	.chat-header-dot {
		position: absolute;
		top: 0.6rem;
		right: 0.6rem;
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 999px;
		background: var(--color-warning);
	}

	.chat-header-btn {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		flex-shrink: 0;
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		transition: background-color 140ms ease, color 140ms ease;
	}

	.chat-header-btn:hover,
	.chat-header-btn.is-open {
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}

	.chat-header-story {
		flex: 1;
		/* One button on the left against two on the right: the missing one's room is kept, so
		   the story stays on the screen's centre. */
		margin-left: 3.1rem;
		min-width: 0;
		display: grid;
		grid-template-columns: minmax(2.25rem, 1fr) minmax(0, auto) minmax(2.25rem, 1fr);
		align-items: center;
		column-gap: 0.4rem;
	}

	.chat-header-faces {
		grid-area: 1 / 1;
		justify-self: end;
		display: flex;
	}

	.chat-header-faces-btn {
		position: relative;
		padding: 0;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		cursor: pointer;
		transition: opacity 120ms ease;
	}

	/* A finger's worth of target round a small face. */
	.chat-header-faces-btn::after {
		content: '';
		position: absolute;
		inset: -0.6rem;
	}

	.chat-header-faces-btn:active {
		opacity: 0.7;
	}

	.chat-header-title {
		min-width: 0;
		border-radius: var(--radius-md);
		transition: opacity 120ms ease;
	}

	.chat-header-title:active {
		opacity: 0.7;
	}

	.chat-header-name {
		grid-area: 1 / 2;
		min-height: 1.6rem;
		font-size: 0.95rem;
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chat-header-setup {
		grid-area: 2 / 1 / 3 / -1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.2rem;
		min-height: 1.4rem;
		font-size: 0.75rem;
		color: var(--color-text-secondary);
	}

	.chat-header-setup-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chat-header-menu {
		position: relative;
		flex-shrink: 0;
	}

	.chat-header-dropdown {
		position: absolute;
		top: calc(100% + 0.25rem);
		right: 0;
		width: max-content;
		min-width: 12rem;
		max-width: calc(100vw - 1rem);
		padding: 0.25rem;
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-md);
		display: flex;
		flex-direction: column;
	}

	.chat-header-item {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		min-height: 2.35rem;
		padding: 0 0.65rem;
		border-radius: var(--radius-md);
		font-size: 0.8125rem;
		color: var(--color-text-primary);
		text-align: left;
	}

	.chat-header-item:hover:not(:disabled) {
		background: var(--color-bg-tertiary);
	}

	.chat-header-item:disabled {
		color: var(--color-text-muted);
		cursor: not-allowed;
	}

	.chat-header-sep {
		height: 1px;
		margin: 0.2rem 0.4rem;
		background: var(--color-border-subtle);
	}
</style>
