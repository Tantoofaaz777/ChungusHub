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
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { messageStore } from '#lib/stores/messages.svelte.ts';
	import { canPinChatShortcut } from '#lib/services/android-client.ts';
	import { pinOpenChatShortcut } from './chat-actions.ts';

	let { list }: { list: Snippet<[Row[][], (row: Row) => void]> } = $props();

	let chat = $derived(chatStore.activeChat);
	let currentPersonaId = $derived(
		(chatStore.currentChatState?.allMessages ?? []).find((m) => m.role === 'user')?.personaId ?? null
	);

	let bookmarksOpen = $state(false);
	let personaDialogOpen = $state(false);
	let shortcutBusy = $state(false);

	type Row = { label: string; icon: IconName; run: () => void; disabled?: boolean; title?: string };

	let rows = $derived<Row[][]>([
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
{/if}
