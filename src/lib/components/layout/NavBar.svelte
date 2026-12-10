<script lang="ts">
	/**
	 * The touch layout's navigation: a bar docked to the bottom edge (the desktop uses the
	 * TitleBar rail instead). Four destinations, each an icon over its name: Chats (Home, or
	 * the chat you were in), Library, Preset (Preset Controls) and Settings. The other
	 * chat-area panels belong to a chat and live behind the chat header's Tools. Left out
	 * while a chat is on screen (AppShell, `inChat`), where the chat header carries the way
	 * back and Tools.
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { closeAllPanels, flushPanels, goHome, panelOpen } from './nav-actions.ts';

	// Chats is where you are whenever nothing covers Home, and on the Chats browser.
	let chatsActive = $derived(!panelOpen() || uiStore.activeOverlay === 'chats');
	let presetActive = $derived(uiStore.activeOverlay === 'presetControls');

	// From a panel, Chats lowers it and shows what was under it, the open chat included;
	// otherwise it goes back to Home.
	function chats() {
		if (panelOpen() && uiStore.activeOverlay !== 'chats') void closeAllPanels();
		else void goHome();
	}

	type Item = { label: string; icon: IconName; active: boolean; act: () => void };
	let items = $derived<Item[]>([
		{ label: 'Chats', icon: 'chat', active: chatsActive, act: chats },
		{ label: 'Library', icon: 'bookOpen', active: uiStore.libraryOpen, act: () => uiStore.toggleLibrary(flushPanels) },
		{ label: 'Preset', icon: 'slidersH', active: presetActive, act: () => uiStore.toggleOverlay('presetControls', flushPanels) },
		{ label: 'Settings', icon: 'settings', active: uiStore.settingsOpen, act: () => uiStore.toggleSettings(flushPanels) }
	]);
</script>

<nav class="nav-bar" aria-label="Main">
	{#each items as item (item.label)}
		<button
			type="button"
			class="nav-bar-btn"
			class:is-active={item.active}
			aria-current={item.active ? 'page' : undefined}
			onclick={item.act}
		>
			<span class="nav-bar-mark"><Icon name={item.icon} class="w-[1.3rem] h-[1.3rem]" /></span>
			<span class="nav-bar-label">{item.label}</span>
		</button>
	{/each}
</nav>

<style>
	/* In the shell's flow, under the app body, so everything above simply ends on it. */
	.nav-bar {
		flex: none;
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		padding: 0.5rem 0.5rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
		border-top: 1px solid var(--color-border);
		background: var(--color-bg-secondary);
	}

	.nav-bar-btn {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
		padding: 0.125rem 0;
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	/* The indicator: a capsule behind the active icon. */
	.nav-bar-mark {
		display: grid;
		place-items: center;
		width: 3.75rem;
		height: 1.875rem;
		border-radius: 999px;
		transition: background-color 140ms ease, color 140ms ease;
	}

	.nav-bar-label {
		font-size: 0.75rem;
		font-weight: 500;
		line-height: 1;
	}

	.nav-bar-btn.is-active {
		color: var(--color-text-primary);
	}

	.nav-bar-btn.is-active .nav-bar-mark {
		background: color-mix(in srgb, var(--color-text-primary) 14%, transparent);
	}

	.nav-bar-btn.is-active .nav-bar-label {
		font-weight: 600;
	}
</style>
