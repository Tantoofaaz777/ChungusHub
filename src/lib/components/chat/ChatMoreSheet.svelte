<script lang="ts">
	/**
	 * What the touch layout's chat header keeps behind its "…": Find in chat, then where the
	 * open chat can take the reader, its tools and Settings. The desktop reaches the same
	 * through its rail and header.
	 */
	import ComposerSheet from './ComposerSheet.svelte';
	import CharacterDetailDialog from '#lib/components/library/CharacterDetailDialog.svelte';
	import type { IconName } from '#lib/components/ui/Icon.svelte';
	import { findInChat, openCharacterChats, startChatWithCharacter } from './chat-actions.ts';
	import { flushPanels, TOOLS, toggleSettingsTab } from '#lib/components/layout/nav-actions.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { chatSearch } from '#lib/stores/chatSearch.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';

	/** `detailOpen` is the character's sheet, which the header's name opens too. */
	let { open, onClose, detailOpen = $bindable(false) }: { open: boolean; onClose: () => void; detailOpen?: boolean } = $props();

	type Row = { label: string; icon: IconName; run: () => void; disabled?: boolean; title?: string; hint?: string };

	let characterEntry = $derived.by(() => {
		const id = chatStore.activeChat?.characterId;
		return id ? characterLibraryStore.entries.find((e) => e.id === id && e.type === 'character') ?? null : null;
	});
	let missingCharacter = $derived(characterEntry ? undefined : "This story's character is gone from the library");

	// A chat switching underneath would leave the old chat's character on the new one.
	$effect(() => {
		void chatStore.activeChatId;
		detailOpen = false;
	});

	function openTool(overlay: OverlayType) {
		if (uiStore.activeOverlay !== overlay) uiStore.openOverlay(overlay, flushPanels);
	}

	// Memory says how it stands (working, behind, failing) where it has something to report.
	let memoryStanding = $derived(memoryStore.standing);

	let rows = $derived<Row[][]>([
		[
			// A second time it puts the search bar away.
			chatSearch.open
				? { label: 'Close search', icon: 'search', run: () => chatSearch.close() }
				: { label: 'Find in chat', icon: 'search', run: () => findInChat() }
		],
		[
			{ label: 'New chat', icon: 'plus', disabled: !characterEntry, title: missingCharacter, run: () => startChatWithCharacter(characterEntry?.id) },
			{ label: 'View character', icon: 'user', disabled: !characterEntry, title: missingCharacter, run: () => (detailOpen = true) },
			{ label: 'Chats', icon: 'chat', hint: "This character's chats", run: openCharacterChats }
		],
		[
			...TOOLS.map((tool): Row => ({
				label: tool.label, icon: tool.icon, run: () => openTool(tool.overlay),
				hint: tool.overlay === 'memory' && memoryStanding.kind !== 'idle' ? memoryStanding.label : tool.hint
			})),
			{ label: 'Prompt Debug', icon: 'wrench', hint: 'The prompt as sent', run: () => { if (!uiStore.debugPanelOpen) uiStore.openDebugPanel(flushPanels); } }
		],
		// As the bar's Settings tab does, so it lands on the list.
		[{ label: 'Settings', icon: 'settings', run: () => { if (!uiStore.settingsOpen) toggleSettingsTab(); } }]
	]);
</script>

<ComposerSheet title="Chat" {open} {onClose} actions={rows} onAction={(row) => row.run()} />

{#if detailOpen && characterEntry}
	<CharacterDetailDialog
		entry={characterEntry}
		onClose={() => (detailOpen = false)}
		onNewChat={(id) => { detailOpen = false; startChatWithCharacter(id); }}
		onEdit={(id) => { detailOpen = false; uiStore.openLibraryEntry(id, 'character', flushPanels); }}
	/>
{/if}
