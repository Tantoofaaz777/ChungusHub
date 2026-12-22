<script lang="ts">
	/**
	 * The chat-area tools as a sheet: Memory, Threads, Prompt Builder and Prompt Debug, then
	 * Library and Settings, which the navigation bar is not there to reach from a chat. Opened
	 * from the touch layout's chat header.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { promptTokensStore } from '#lib/stores/promptTokens.svelte.ts';
	import { flushPanels, TOOLS, toggleSettingsTab, type Tool } from './nav-actions.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();

	let memoryStanding = $derived(memoryStore.standing);

	function openTool(overlay: OverlayType) {
		onClose();
		if (uiStore.activeOverlay !== overlay) uiStore.openOverlay(overlay, flushPanels);
	}

	// Settings → Prompt Builder, which opens on the preset in use.
	function openBuilder() {
		onClose();
		uiStore.gotoSettingsPage('prompt-builder');
		uiStore.openSettings(flushPanels);
	}

	function openDebug() {
		onClose();
		if (!uiStore.debugPanelOpen) uiStore.openDebugPanel(flushPanels);
	}

	function openLibrary() {
		onClose();
		if (!uiStore.libraryOpen) uiStore.toggleLibrary(flushPanels);
	}

	// As the bar's Settings tab does, so it never lands on the builder, which has its own tile.
	function openSettings() {
		onClose();
		if (!uiStore.settingsOpen) toggleSettingsTab();
	}

	// A tile says what its tool is for, unless the tool has something to report: Memory's
	// standing (working, behind, failing) takes the hint's place.
	function hintFor(tool: Tool): string {
		if (tool.overlay !== 'memory' || memoryStanding.kind === 'idle') return tool.hint;
		return memoryStanding.label;
	}
</script>

<!-- No X: a tap on the dimmed chat above it, or Escape, closes the sheet. -->
<Dialog {open} {onClose} title="Tools" titleAlign="center" titleDivider={false} hideClose size="sm" placement="sheet" bare>
	<div class="tools-grid">
		{#each TOOLS as tool (tool.overlay)}
			{const reporting = $derived(tool.overlay === 'memory' && memoryStanding.kind !== 'idle')}
			<button
				type="button"
				class={['tools-tile', { 'is-active': uiStore.activeOverlay === tool.overlay }]}
				onclick={() => openTool(tool.overlay)}
			>
				<span class="tools-head">
					<span class="tools-icon">
						{#if tool.overlay === 'memory'}
							<MemoryNavStatus icon={tool.icon} />
						{:else}
							<Icon name={tool.icon} class="w-3.5 h-3.5" />
						{/if}
					</span>
					<span class="tools-name">{tool.label}</span>
				</span>
				<span class={['tools-hint', { 'is-status': reporting }]}>{hintFor(tool)}</span>
			</button>
		{/each}
		<button type="button" class="tools-tile" onclick={openBuilder}>
			<span class="tools-head">
				<span class="tools-icon"><Icon name="promptBuilder" class="w-3.5 h-3.5" /></span>
				<span class="tools-name">Prompt Builder</span>
			</span>
			<span class="tools-hint">Edit the preset in use</span>
		</button>
		<button type="button" class={['tools-tile', { 'is-active': uiStore.debugPanelOpen }]} onclick={openDebug}>
			<span class="tools-head">
				<span class={['tools-icon', { 'has-warning': !!promptTokensStore.warning }]}>
					<Icon name={promptTokensStore.warning ? 'warning' : 'wrench'} class="w-3.5 h-3.5" />
				</span>
				<span class="tools-name">Prompt Debug</span>
			</span>
			<span class={['tools-hint', { 'is-warning': !!promptTokensStore.warning }]}>
				{promptTokensStore.warning || 'The prompt as sent'}
			</span>
		</button>
		<button type="button" class="tools-tile" onclick={openLibrary}>
			<span class="tools-head">
				<span class="tools-icon"><Icon name="bookOpen" class="w-3.5 h-3.5" /></span>
				<span class="tools-name">Library</span>
			</span>
			<span class="tools-hint">Characters, personas, lorebooks</span>
		</button>
		<button type="button" class="tools-tile" onclick={openSettings}>
			<span class="tools-head">
				<span class="tools-icon"><Icon name="settings" class="w-3.5 h-3.5" /></span>
				<span class="tools-name">Settings</span>
			</span>
			<span class="tools-hint">Connections, appearance, app</span>
		</button>
	</div>
</Dialog>

<style>
	.tools-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.625rem;
		/* Bare dialog: this is the only inset, so the tiles run as close to the edges as the
		   title above them. */
		padding: 0.25rem 1rem 1.25rem;
	}

	.tools-tile {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.375rem;
		min-width: 0;
		padding: 0.875rem;
		/* A shade off the sheet itself in any palette, as in the mockup: a quiet raised tile,
		   not a filled button. */
		border: 1px solid color-mix(in srgb, var(--color-text-primary) 9%, transparent);
		border-radius: 0.875rem;
		background: color-mix(in srgb, var(--color-text-primary) 5%, transparent);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		text-align: left;
		cursor: pointer;
		transition: border-color 140ms ease, background-color 140ms ease;
	}

	.tools-tile:hover {
		background: color-mix(in srgb, var(--color-text-primary) 8%, transparent);
	}

	/* The tool already open over the chat. */
	.tools-tile.is-active {
		border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
	}

	/* Icon and name on one line, the hint under both, as in the mockup. */
	.tools-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
	}

	.tools-icon {
		position: relative;
		display: grid;
		place-items: center;
		flex-shrink: 0;
		width: 1.125rem;
		height: 1.125rem;
		color: var(--color-text-secondary);
	}

	.tools-tile.is-active .tools-icon {
		color: var(--color-accent);
	}

	.tools-icon :global(svg) {
		width: 1.0625rem;
		height: 1.0625rem;
	}

	.tools-icon.has-warning {
		color: var(--color-warning);
	}

	.tools-name {
		font-size: 0.875rem;
		font-weight: 600;
	}

	.tools-hint {
		font-size: 0.75rem;
		line-height: 1.35;
		color: var(--color-text-muted);
		overflow-wrap: anywhere;
	}

	.tools-hint.is-status {
		color: var(--color-text-secondary);
	}

	.tools-hint.is-warning {
		color: var(--color-warning);
	}
</style>
