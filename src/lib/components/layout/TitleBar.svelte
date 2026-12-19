<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import { shortcutLabel } from '#lib/components/ui/ShortcutsSheet.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { promptTokensStore } from '#lib/stores/promptTokens.svelte.ts';
	import { flushPanels, goHome } from './nav-actions.ts';

	let activeOverlay = $derived(uiStore.activeOverlay);
	let settingsOpen = $derived(uiStore.settingsOpen);
	let libraryOpen = $derived(uiStore.libraryOpen);

	const flush = flushPanels;

	const shortcut = shortcutLabel;

	function handleToggleOverlay(overlay: OverlayType) {
		// Toggle: clicking the active button again closes the panel.
		uiStore.toggleOverlay(overlay, flush);
	}

	const handleGoHome = goHome;

	// The desktop rail (the touch layout navigates with NavBar and the chat header instead).
	// The tools at the top each open a chat-area overlay; Home, Library and Settings sit at
	// the bottom. Chats is reached from the composer's Chat actions menu.
	type NavItem = {
		overlay: OverlayType;
		icon: 'slidersH' | 'brain' | 'threads';
		title: string;
	};

	const NAV: NavItem[] = [
		{ overlay: 'presetControls', icon: 'slidersH', title: 'Preset Controls' },
		{ overlay: 'memory', icon: 'brain', title: 'Memory' },
		{ overlay: 'threads', icon: 'threads', title: 'Threads' }
	];

	const nav = NAV;

	// Requested generation and summaries needing review share the panel's status.
	let memoryStanding = $derived(memoryStore.standing);
	function titleFor(item: NavItem): string {
		if (item.overlay !== 'memory' || memoryStanding.kind === 'idle') return item.title;
		return `${item.title} · ${memoryStanding.label}`;
	}
</script>

{#snippet settingsButton()}
			<div class={['overlay-split', { 'is-open': settingsOpen }]}>
				<button
					type="button"
					class={['overlay-split-main', { 'is-open': settingsOpen }]}
					aria-label={settingsOpen ? `Close Settings (${shortcut(',')})` : `Settings (${shortcut(',')})`}
					title={settingsOpen ? `Close Settings (${shortcut(',')})` : `Settings (${shortcut(',')})`}
					onclick={() => uiStore.toggleSettings(flush)}
				>
					<Icon name="settings" class="w-3.5 h-3.5" />
				</button>
			</div>
{/snippet}

{#snippet homeButton()}
			<button
				type="button"
				class={['overlay-btn', { 'is-active-tint': uiStore.welcomeOpen }]}
				title="Home"
				aria-label="Home"
				onclick={handleGoHome}
			>
				<Icon name="home" class="w-3.5 h-3.5" />
			</button>
{/snippet}

{#snippet toolButtons()}
			{#each nav as item (item.overlay)}
				<button
					type="button"
					class={['overlay-btn', { 'is-active-tint': activeOverlay === item.overlay }]}
					title={titleFor(item)}
					aria-label={titleFor(item)}
					onclick={() => handleToggleOverlay(item.overlay)}
				>
					{#if item.overlay === 'memory'}
						<MemoryNavStatus icon={item.icon} />
					{:else}
						<Icon name={item.icon} class="w-3.5 h-3.5" />
					{/if}
				</button>
			{/each}
{/snippet}

{#snippet debugButton()}
			<button
				type="button"
				class={['overlay-btn', {
					'is-active-tint': uiStore.debugPanelOpen,
					'has-warning': !!promptTokensStore.warning
				}]}
				title={promptTokensStore.warning ? `Prompt Debug · ${promptTokensStore.warning}` : 'Prompt Debug'}
				aria-label={promptTokensStore.warning ? `Prompt Debug · ${promptTokensStore.warning}` : 'Prompt Debug'}
				aria-expanded={uiStore.debugPanelOpen}
				onclick={() => uiStore.toggleDebugPanel(flush)}
			>
				<Icon name="wrench" class="w-3.5 h-3.5" />
				{#if promptTokensStore.warning}<span class="prompt-warning"><Icon name="warning" class="w-2.5 h-2.5" /></span>{/if}
			</button>
{/snippet}

{#snippet libraryButton()}
			<div class={['overlay-split', { 'is-open': libraryOpen }]}>
				<button
					type="button"
					class={['overlay-split-main', { 'is-open': libraryOpen }]}
					aria-label={libraryOpen ? `Close Library (${shortcut('L')})` : `Library (${shortcut('L')})`}
					title={libraryOpen ? `Close Library (${shortcut('L')})` : `Library (${shortcut('L')})`}
					onclick={() => uiStore.toggleLibrary(flush)}
				>
					<Icon name="bookOpen" class="w-3.5 h-3.5" />
				</button>
			</div>
{/snippet}

<header class="title-bar">
	<div class="title-bar-inner">
		<div class="nav-group nav-group-tools">
			{@render toolButtons()}
			{@render debugButton()}
		</div>
		<div class="nav-group nav-group-bottom">
			{@render homeButton()}
			{@render libraryButton()}
			{@render settingsButton()}
		</div>
	</div>
</header>

<style>
	.title-bar {
		position: relative;
		/* Grow by the notch/status-bar inset; the content row stays 2.5rem. */
		height: calc(2.5rem + env(safe-area-inset-top, 0px));
		padding-top: env(safe-area-inset-top, 0px);
		flex-shrink: 0;
		background: color-mix(in srgb, var(--color-bg-secondary) 87%, transparent);
		border-bottom: 1px solid var(--color-border-subtle);
		isolation: isolate;
		overflow: visible;
		z-index: 80;
	}

	.title-bar-inner {
		/* Capped at the chat column so the end buttons follow the dock edges. */
		height: 100%;
		max-width: var(--chat-col-max);
		margin: 0 auto;
		padding: 0 0.5rem;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		-webkit-app-region: no-drag;
	}

	.nav-group {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
		flex-shrink: 0;
	}

	.overlay-btn {
		/* Anchors the Memory button's status indicator, which is absolutely positioned so the
		   cluster's geometry never depends on what memory is doing. */
		position: relative;
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-text-secondary);
		height: 1.8rem;
		border-radius: var(--radius-md);
		padding: 0 0.5rem;
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-family: var(--font-ui);
		font-size: 0.74rem;
		font-weight: 600;
		cursor: pointer;
		white-space: nowrap;
		transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
		-webkit-app-region: no-drag;
	}

	.overlay-btn:hover {
		background: color-mix(in srgb, var(--color-bg-tertiary) 86%, transparent);
		color: var(--color-text-primary);
	}

	/* Scoped active tint: the canonical .is-active-tint recipe is in a cascade layer,
	   so this unlayered scoped base would otherwise override it. Placed after :hover so
	   the open overlay's button stays tinted while hovered. */
	.overlay-btn.is-active-tint {
		color: var(--color-accent);
		background: color-mix(in srgb, var(--color-accent) 13%, transparent);
		border-color: color-mix(in srgb, var(--color-accent) 33%, transparent);
	}

	.overlay-btn.has-warning { color: var(--color-warning); }
	.prompt-warning { position: absolute; top: -2px; right: -2px; display: inline-flex; color: var(--color-warning); }

	/* Settings and Library are drawn as a box around their toggle (they once carried a pin
	   segment beside it, on wide touch screens with the old top bar): the box carries the
	   open state's border and the focus ring. */
	.overlay-split {
		display: inline-flex;
		align-items: stretch;
		height: 1.8rem;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		overflow: hidden;
		color: var(--color-text-secondary);
		transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
		-webkit-app-region: no-drag;
	}

	.overlay-split.is-open {
		border-color: color-mix(in srgb, var(--color-accent) 32%, transparent);
	}

	.overlay-split-main.is-open {
		background: color-mix(in srgb, var(--color-accent) 14%, transparent);
		color: var(--color-accent);
	}

	.overlay-split-main {
		border: 0;
		background: transparent;
		color: inherit;
		display: inline-flex;
		align-items: center;
		cursor: pointer;
		font-family: var(--font-ui);
		font-size: 0.74rem;
		font-weight: 600;
		white-space: nowrap;
		transition: background-color 140ms ease, color 140ms ease;
		-webkit-app-region: no-drag;
	}

	.overlay-split-main {
		gap: 0.35rem;
		padding: 0 0.5rem;
	}

	.overlay-split-main:hover {
		background: color-mix(in srgb, var(--color-bg-tertiary) 86%, transparent);
		color: var(--color-text-primary);
	}

	/* The box clips its own rounded corners, and the app's focus ring is drawn OUTSIDE the
	   element it belongs to, so a ring on the button inside would be clipped away. The ring
	   goes on the BOX instead, which nothing clips and whose corners it follows, and the
	   button says it holds the keyboard with a wash of the same accent. Last in the block:
	   the wash has to beat the open tint above it. */
	.overlay-split:has(:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.overlay-split-main:focus-visible {
		outline: none;
		background: color-mix(in srgb, var(--color-accent) 26%, transparent);
	}

	:global(.desktop-shell) .title-bar {
		width:2.75rem; height:100%; padding-top:0; border-bottom:0;
		border-right:1px solid var(--color-border-subtle); overflow-y:auto; scrollbar-width:none;
	}
	:global(.desktop-right) .title-bar { border-right:0; border-left:1px solid var(--color-border-subtle); }
	:global(.desktop-shell) .title-bar-inner {
		flex-direction:column; max-width:none; margin:0; padding:0.65rem 0.3rem; gap:1rem; min-height:25rem;
	}
	:global(.desktop-shell) .nav-group { flex-direction:column; gap:0.45rem; }
	:global(.desktop-shell) .overlay-btn,
	:global(.desktop-shell) .overlay-split { width:2rem; height:2.65rem; justify-content:center; padding:0; }
	:global(.desktop-shell) .overlay-split-main { width:100%; justify-content:center; padding:0; }
	:global(.desktop-shell) .title-bar :global(svg[class~="w-3.5"]) { width:1.125rem; height:1.125rem; }

</style>
