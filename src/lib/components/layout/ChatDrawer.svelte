<script lang="ts">
	/**
	 * The open chat's drawer in the touch layout, opened from the chat header: New chat and
	 * View character, then Library and Settings, which the navigation bar is not there to reach
	 * from a chat, then the chat-area tools and this character's other chats.
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import CharacterDetailDialog from '#lib/components/library/CharacterDetailDialog.svelte';
	import { openCharacterChats, startChatWithCharacter } from '#lib/components/chat/chat-actions.ts';
	import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { promptTokensStore } from '#lib/stores/promptTokens.svelte.ts';
	import { flushPanels, TOOLS, toggleSettingsTab, type Tool } from './nav-actions.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();

	let memoryStanding = $derived(memoryStore.standing);
	let characterEntry = $derived.by(() => {
		const id = chatStore.activeChat?.characterId;
		return id ? characterLibraryStore.entries.find((e) => e.id === id && e.type === 'character') ?? null : null;
	});
	let missingCharacter = $derived(characterEntry ? undefined : "This story's character is gone from the library");
	let detailOpen = $state(false);

	// A chat switching underneath would leave the old chat's character on the new one.
	$effect(() => {
		void chatStore.activeChatId;
		detailOpen = false;
	});

	/** Every choice in the drawer closes it first, then acts. */
	function pick(act: () => void) {
		onClose();
		act();
	}

	function openTool(overlay: OverlayType) {
		if (uiStore.activeOverlay !== overlay) uiStore.openOverlay(overlay, flushPanels);
	}

	function openDebug() {
		if (!uiStore.debugPanelOpen) uiStore.openDebugPanel(flushPanels);
	}

	function openLibrary() {
		if (!uiStore.libraryOpen) uiStore.toggleLibrary(flushPanels);
	}

	// As the bar's Settings tab does, so it never lands on the builder, which has its own row.
	function openSettings() {
		if (!uiStore.settingsOpen) toggleSettingsTab();
	}

	// A row says what its tool is for, unless the tool has something to report: Memory's
	// standing (working, behind, failing) takes the hint's place.
	function hintFor(tool: Tool): string {
		if (tool.overlay !== 'memory' || memoryStanding.kind === 'idle') return tool.hint;
		return memoryStanding.label;
	}
</script>

{#snippet row(icon: IconName, name: string, hint: string, run: () => void, active = false)}
	<button type="button" class={['drawer-row', { 'is-active': active }]} onclick={() => pick(run)}>
		<span class="drawer-icon"><Icon name={icon} class="w-4 h-4" /></span>
		<span class="drawer-text">
			<span class="drawer-name">{name}</span>
			<span class="drawer-hint">{hint}</span>
		</span>
	</button>
{/snippet}

<Dialog {open} {onClose} label="Menu" placement="left" bare>
	<nav class="drawer panel-scroll">
		<div class="drawer-shortcuts">
			<button
				type="button"
				class="drawer-button is-primary"
				disabled={!characterEntry}
				title={missingCharacter}
				onclick={() => pick(() => startChatWithCharacter(characterEntry?.id))}
			>
				<Icon name="plus" class="w-4 h-4" />
				New chat
			</button>
			<button
				type="button"
				class="drawer-button"
				disabled={!characterEntry}
				title={missingCharacter}
				onclick={() => pick(() => (detailOpen = true))}
			>
				<Icon name="user" class="w-4 h-4" />
				View character
			</button>
			<div class="drawer-pair">
				<button type="button" class="drawer-button" onclick={() => pick(openLibrary)}>
					<Icon name="bookOpen" class="w-4 h-4" />
					Library
				</button>
				<button type="button" class="drawer-button" onclick={() => pick(openSettings)}>
					<Icon name="settings" class="w-4 h-4" />
					Settings
				</button>
			</div>
		</div>

		<div class="drawer-rule" role="separator"></div>

		{#each TOOLS as tool (tool.overlay)}
			{const reporting = $derived(tool.overlay === 'memory' && memoryStanding.kind !== 'idle')}
			<button
				type="button"
				class={['drawer-row', { 'is-active': uiStore.activeOverlay === tool.overlay }]}
				onclick={() => pick(() => openTool(tool.overlay))}
			>
				<span class="drawer-icon">
					{#if tool.overlay === 'memory'}
						<MemoryNavStatus icon={tool.icon} />
					{:else}
						<Icon name={tool.icon} class="w-4 h-4" />
					{/if}
				</span>
				<span class="drawer-text">
					<span class="drawer-name">{tool.label}</span>
					<span class={['drawer-hint', { 'is-status': reporting }]}>{hintFor(tool)}</span>
				</span>
			</button>
		{/each}
		<!-- Settings → Prompt Builder, which opens on the preset in use. -->
		{@render row('promptBuilder', 'Prompt Builder', 'Edit the preset in use', () => uiStore.openBuilder(flushPanels))}
		<button
			type="button"
			class={['drawer-row', { 'is-active': uiStore.debugPanelOpen }]}
			onclick={() => pick(openDebug)}
		>
			<span class={['drawer-icon', { 'has-warning': !!promptTokensStore.warning }]}>
				<Icon name={promptTokensStore.warning ? 'warning' : 'wrench'} class="w-4 h-4" />
			</span>
			<span class="drawer-text">
				<span class="drawer-name">Prompt Debug</span>
				<span class={['drawer-hint', { 'is-warning': !!promptTokensStore.warning }]}>
					{promptTokensStore.warning || 'The prompt as sent'}
				</span>
			</span>
		</button>
		{@render row('chat', 'Chats', "This character's chats", openCharacterChats)}
	</nav>
</Dialog>

{#if detailOpen && characterEntry}
	<CharacterDetailDialog
		entry={characterEntry}
		onClose={() => (detailOpen = false)}
		onNewChat={(id) => { detailOpen = false; startChatWithCharacter(id); }}
		onEdit={(id) => { detailOpen = false; uiStore.openLibraryEntry(id, 'character', flushPanels); }}
	/>
{/if}

<style>
	.drawer {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: calc(1rem + env(safe-area-inset-top, 0px)) 0.75rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
		font-family: var(--font-ui);
		color: var(--color-text-primary);
	}

	.drawer-shortcuts {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.drawer-pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}

	.drawer-button {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		min-width: 0;
		height: 2.9rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
		font-weight: 600;
		transition: background-color 140ms ease;
	}

	.drawer-button:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-text-primary) 4%, var(--color-bg-tertiary));
	}

	.drawer-button.is-primary {
		border-color: color-mix(in srgb, var(--color-accent) 38%, transparent);
		background: color-mix(in srgb, var(--color-accent) 9%, transparent);
		color: var(--color-accent);
	}

	.drawer-button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	/* A faint line that fades out at both ends: the shortcuts and the list read as two groups
	   without a hard edge between them. */
	.drawer-rule {
		flex-shrink: 0;
		height: 1px;
		margin: 0.9rem 0 0.5rem;
		background: linear-gradient(90deg, transparent, var(--color-border) 25%, var(--color-border) 75%, transparent);
	}

	.drawer-row {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.75rem;
		padding: 0.55rem 0.75rem;
		border-radius: var(--radius-md);
		text-align: left;
		transition: background-color 140ms ease;
	}

	.drawer-row:hover {
		background: var(--color-bg-tertiary);
	}

	/* The tool already open over the chat. */
	.drawer-row.is-active {
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
	}

	.drawer-icon {
		position: relative;
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 2rem;
		height: 2rem;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
		color: var(--color-text-secondary);
	}

	.drawer-icon :global(svg) {
		width: 1.0625rem;
		height: 1.0625rem;
	}

	.drawer-row.is-active .drawer-icon {
		border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
		color: var(--color-accent);
	}

	.drawer-icon.has-warning {
		color: var(--color-warning);
	}

	.drawer-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}

	.drawer-name {
		font-size: 0.875rem;
	}

	.drawer-hint {
		font-size: 0.72rem;
		line-height: 1.35;
		color: var(--color-text-muted);
		overflow-wrap: anywhere;
	}

	.drawer-hint.is-status {
		color: var(--color-text-secondary);
	}

	.drawer-hint.is-warning {
		color: var(--color-warning);
	}
</style>
