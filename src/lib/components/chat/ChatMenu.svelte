<script lang="ts">
	/**
	 * The open chat's own actions and the dialogs they raise: what acts on the conversation
	 * rather than on the next message. The touch composer's sheet lists them; the desktop
	 * composer's Chat actions menu carries the same acts.
	 */
	import type { Snippet } from 'svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import ChatBookmarksDialog from './ChatBookmarksDialog.svelte';
	import ChatPersonaDialog from './ChatPersonaDialog.svelte';
	import CharacterDetailDialog from '#lib/components/library/CharacterDetailDialog.svelte';
	import { flushPanels, goHome } from '#lib/components/layout/nav-actions.ts';
	import { chatSearch } from '#lib/stores/chatSearch.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { canPinChatShortcut } from '#lib/services/android-client.ts';
	import { findInChat, openCharacterChats, pinOpenChatShortcut, startChatWithCharacter } from './chat-actions.ts';

	let { list }: { list: Snippet<[Row[][], (row: Row) => void]> } = $props();

	let chat = $derived(chatStore.activeChat);
	let currentPersonaId = $derived(
		(chatStore.currentChatState?.allMessages ?? []).find((m) => m.role === 'user')?.personaId ?? null
	);

	let bookmarksOpen = $state(false);
	let personaDialogOpen = $state(false);
	let shortcutBusy = $state(false);

	type Row = { label: string; icon: IconName; run: () => void; disabled?: boolean; title?: string; hint?: string };

	let detailOpen = $state(false);
	let characterEntry = $derived.by(() => {
		const id = chat?.characterId;
		return id ? characterLibraryStore.entries.find((e) => e.id === id && e.type === 'character') ?? null : null;
	});
	let missingCharacter = $derived(characterEntry ? undefined : "This story's character is gone from the library");

	let rows = $derived<Row[][]>([
		// Where the story can take the reader. The top bar has no Home, so it is here.
		[
			{ label: 'Home', icon: 'home', run: () => void goHome() },
			{ label: 'Chats', icon: 'chat', hint: "This character's chats", run: openCharacterChats },
			{ label: 'New chat', icon: 'plus', disabled: !characterEntry, title: missingCharacter, run: () => startChatWithCharacter(characterEntry?.id) },
			{ label: 'View character', icon: 'user', disabled: !characterEntry, title: missingCharacter, run: () => (detailOpen = true) },
			// A second time it puts the search bar away.
			chatSearch.open
				? { label: 'Close search', icon: 'search', run: () => chatSearch.close() }
				: { label: 'Find in chat', icon: 'search', run: () => findInChat() }
		],
		[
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
		row.run();
	}

	// A chat switching under an open menu would offer the old chat's actions on the new one.
	$effect(() => {
		void chatStore.activeChatId;
		bookmarksOpen = false;
		personaDialogOpen = false;
		detailOpen = false;
	});
</script>

{#if chat}
	{@render list(rows, pick)}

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
			onEdit={(id) => { detailOpen = false; uiStore.openLibraryEntry(id, 'character', flushPanels); }}
		/>
	{/if}
{/if}
