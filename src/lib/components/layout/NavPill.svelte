<script lang="ts">
	/**
	 * The mobile layout beta's navigation: a floating pill at the bottom of the screen in place
	 * of the classic title bar. Four destinations, icons only: Chats (Home, or the chat you
	 * were in), Library, Tools (a sheet with the chat-area panels) and Settings.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { promptTokensStore } from '#lib/stores/promptTokens.svelte.ts';
	import { mobileLayoutStore } from '#lib/stores/mobile-layout.svelte.ts';
	import { closeAllPanels, flushPanels, goHome, panelOpen } from './nav-actions.ts';

	let toolsOpen = $state(false);

	type Tool = { overlay: OverlayType; icon: 'sliders' | 'brain' | 'threads'; label: string };
	const TOOLS: Tool[] = [
		{ overlay: 'presetControls', icon: 'sliders', label: 'Preset Controls' },
		{ overlay: 'memory', icon: 'brain', label: 'Memory' },
		{ overlay: 'threads', icon: 'threads', label: 'Threads' }
	];

	let toolActive = $derived(
		uiStore.debugPanelOpen || TOOLS.some((t) => t.overlay === uiStore.activeOverlay)
	);
	// Chats is where you are whenever nothing covers the chat or Home, and on the Chats browser.
	let chatsActive = $derived(!panelOpen() || uiStore.activeOverlay === 'chats');
	let memoryStanding = $derived(memoryStore.standing);
	// The two things the old bar showed on its own buttons, now hidden one tap down.
	let toolsNeedsLook = $derived(
		!!promptTokensStore.warning || memoryStanding.kind === 'behind' || memoryStanding.kind === 'error'
	);

	// From a panel, Chats lowers it and shows what was under it, the open chat included;
	// from the chat itself, it goes back to Home.
	function chats() {
		if (panelOpen() && uiStore.activeOverlay !== 'chats') void closeAllPanels();
		else void goHome();
	}

	function openTool(overlay: OverlayType) {
		toolsOpen = false;
		if (uiStore.activeOverlay !== overlay) uiStore.openOverlay(overlay, flushPanels);
	}

	function openDebug() {
		toolsOpen = false;
		if (!uiStore.debugPanelOpen) uiStore.openDebugPanel(flushPanels);
	}

	function memoryLabel(tool: Tool): string {
		if (tool.overlay !== 'memory' || memoryStanding.kind === 'idle') return tool.label;
		return `${tool.label} · ${memoryStanding.label}`;
	}
</script>

<!-- Steps aside while the composer has focus, like the keyboard it usually shares the
     bottom of the screen with; inert then, so nothing invisible takes a tap or a Tab. -->
<nav class="nav-pill surface-float" class:is-hidden={mobileLayoutStore.composing} inert={mobileLayoutStore.composing} aria-label="Main">
	<button
		type="button"
		class="nav-pill-btn"
		class:is-active={chatsActive}
		aria-label="Chats"
		aria-current={chatsActive ? 'page' : undefined}
		title="Chats"
		onclick={chats}
	>
		<Icon name="chat" class="w-[1.3rem] h-[1.3rem]" />
	</button>
	<button
		type="button"
		class="nav-pill-btn"
		class:is-active={uiStore.libraryOpen}
		aria-label="Library"
		aria-current={uiStore.libraryOpen ? 'page' : undefined}
		title="Library"
		onclick={() => uiStore.toggleLibrary(flushPanels)}
	>
		<Icon name="bookOpen" class="w-[1.3rem] h-[1.3rem]" />
	</button>
	<button
		type="button"
		class="nav-pill-btn"
		class:is-active={toolActive}
		aria-label="Tools"
		aria-haspopup="dialog"
		aria-expanded={toolsOpen}
		title="Tools"
		onclick={() => (toolsOpen = true)}
	>
		<Icon name="sliders" class="w-[1.3rem] h-[1.3rem]" />
		{#if toolsNeedsLook}<span class="nav-pill-dot" aria-hidden="true"></span>{/if}
	</button>
	<button
		type="button"
		class="nav-pill-btn"
		class:is-active={uiStore.settingsOpen}
		aria-label="Settings"
		aria-current={uiStore.settingsOpen ? 'page' : undefined}
		title="Settings"
		onclick={() => uiStore.toggleSettings(flushPanels)}
	>
		<Icon name="settings" class="w-[1.3rem] h-[1.3rem]" />
	</button>
</nav>

<Dialog open={toolsOpen} onClose={() => (toolsOpen = false)} title="Tools" titleAlign="left" size="sm" placement="sheet">
	<div class="tools-list">
		{#each TOOLS as tool (tool.overlay)}
			<button
				type="button"
				class="tools-row"
				class:is-active={uiStore.activeOverlay === tool.overlay}
				onclick={() => openTool(tool.overlay)}
			>
				<span class="tools-icon">
					{#if tool.overlay === 'memory'}
						<MemoryNavStatus icon={tool.icon} />
					{:else}
						<Icon name={tool.icon} class="w-3.5 h-3.5" />
					{/if}
				</span>
				<span class="tools-label">{memoryLabel(tool)}</span>
			</button>
		{/each}
		<button type="button" class="tools-row" class:is-active={uiStore.debugPanelOpen} onclick={openDebug}>
			<span class="tools-icon" class:has-warning={!!promptTokensStore.warning}>
				<Icon name={promptTokensStore.warning ? 'warning' : 'wrench'} class="w-3.5 h-3.5" />
			</span>
			<span class="tools-label">
				Prompt Debug{#if promptTokensStore.warning}<span class="tools-note"> · {promptTokensStore.warning}</span>{/if}
			</span>
		</button>
	</div>
</Dialog>

<style>
	.nav-pill {
		position: fixed;
		left: 50%;
		bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
		transform: translateX(-50%);
		z-index: 70;
		display: flex;
		gap: 0.25rem;
		padding: 0.35rem;
		border: 1px solid var(--color-border-raised);
		border-radius: 999px;
		box-shadow: var(--shadow-lg);
		transition: opacity 160ms ease, transform 160ms ease;
	}

	.nav-pill.is-hidden {
		opacity: 0;
		transform: translate(-50%, 1rem);
		pointer-events: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.nav-pill { transition: none; }
	}

	.nav-pill-btn {
		position: relative;
		display: grid;
		place-items: center;
		width: 4rem;
		height: 3rem;
		border: 0;
		border-radius: 999px;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		transition: background-color 140ms ease, color 140ms ease;
	}

	.nav-pill-btn:hover {
		color: var(--color-text-primary);
	}

	.nav-pill-btn.is-active {
		background: var(--color-text-primary);
		color: var(--color-bg-primary);
	}

	.nav-pill-dot {
		position: absolute;
		top: 0.6rem;
		right: 1.15rem;
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 999px;
		background: var(--color-warning);
	}

	.tools-list {
		display: flex;
		flex-direction: column;
		padding: 0.25rem 0.5rem 0.75rem;
	}

	.tools-row {
		display: flex;
		align-items: center;
		gap: 0.85rem;
		min-height: 3.25rem;
		padding: 0 0.75rem;
		border: 0;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 0.95rem;
		text-align: left;
		cursor: pointer;
	}

	.tools-row:hover {
		background: var(--color-bg-tertiary);
	}

	.tools-row.is-active {
		color: var(--color-accent);
	}

	.tools-icon {
		position: relative;
		display: grid;
		place-items: center;
		width: 1.5rem;
		color: var(--color-text-secondary);
	}

	.tools-row.is-active .tools-icon {
		color: inherit;
	}

	.tools-icon :global(svg) {
		width: 1.15rem;
		height: 1.15rem;
	}

	.tools-icon.has-warning {
		color: var(--color-warning);
	}

	.tools-note {
		color: var(--color-text-muted);
		font-size: 0.8rem;
	}
</style>
