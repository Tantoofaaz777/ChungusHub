<script lang="ts">
	/**
	 * The open chat's own actions under a menu button, in the touch composer's strip: what acts on the
	 * conversation rather than on the next message. Every row runs the same action the desktop
	 * composer's Chat actions menu runs (chat-actions.ts). It opens upwards.
	 */
	import type { Snippet } from 'svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import ChatBookmarksDialog from './ChatBookmarksDialog.svelte';
	import ChatPersonaDialog from './ChatPersonaDialog.svelte';
	import CharacterDetailDialog from '#lib/components/library/CharacterDetailDialog.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import { menuMotion } from '#lib/components/ui/menu-motion.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { canPinChatShortcut } from '#lib/services/android-client.ts';
	import { openCharacterChats, pinOpenChatShortcut, startChatWithCharacter } from './chat-actions.ts';

	/** The button that opens the menu, drawn by the strip so it wears the strip's own style. */
	let { trigger }: { trigger: Snippet<[boolean, () => void]> } = $props();

	let chat = $derived(chatStore.activeChat);
	let characterEntry = $derived.by(() => {
		const id = chat?.characterId;
		return id ? characterLibraryStore.entries.find((e) => e.id === id && e.type === 'character') ?? null : null;
	});
	let currentPersonaId = $derived(
		(chatStore.currentChatState?.allMessages ?? []).find((m) => m.role === 'user')?.personaId ?? null
	);

	let menuOpen = $state(false);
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
	<div class="chat-menu" bind:this={menuWrap}>
		{@render trigger(menuOpen, () => (menuOpen = !menuOpen))}
		{#if menuOpen}
			<div transition:menuMotion class="chat-menu-dropdown surface-float" role="menu" aria-label="Chat menu">
				{#each rows as group, groupIndex (groupIndex)}
					{#if groupIndex > 0}<div class="chat-menu-sep" role="separator"></div>{/if}
					{#each group as row (row.label)}
						<button
							type="button"
							role="menuitem"
							class="chat-menu-item"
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
	/* Deliberately not positioned: the menu hangs from the composer box round it, so it opens
	   above the whole box rather than over the draft. */
	.chat-menu {
		flex-shrink: 0;
	}

	.chat-menu-dropdown {
		position: absolute;
		bottom: calc(100% + 0.5rem);
		left: 0;
		z-index: 30;
		width: max-content;
		min-width: 12rem;
		max-width: calc(100vw - 1rem);
		max-height: 50dvh;
		overflow-y: auto;
		padding: 0.25rem;
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-md);
		display: flex;
		flex-direction: column;
		font-family: var(--font-ui);
	}

	.chat-menu-item {
		flex-shrink: 0;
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

	.chat-menu-item:hover:not(:disabled) {
		background: var(--color-bg-tertiary);
	}

	.chat-menu-item:disabled {
		color: var(--color-text-muted);
		cursor: not-allowed;
	}

	.chat-menu-sep {
		height: 1px;
		margin: 0.2rem 0.4rem;
		background: var(--color-border-subtle);
	}
</style>
