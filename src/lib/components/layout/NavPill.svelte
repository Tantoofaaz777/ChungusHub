<script lang="ts">
	/**
	 * The touch layout's navigation: a floating pill at the bottom of the screen (the desktop
	 * uses the TitleBar rail instead). Four destinations, icons only: Chats (Home, or the chat you
	 * were in), Library, Tools (a sheet with the chat-area panels) and Settings. Left out
	 * while a chat is on screen (AppShell, `inChat`), where the chat header carries the way
	 * back and Tools.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import ToolsSheet from './ToolsSheet.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { closeAllPanels, flushPanels, goHome, panelOpen, toolOpen, toolsNeedLook } from './nav-actions.ts';

	let toolsOpen = $state(false);

	// Chats is where you are whenever nothing covers Home, and on the Chats browser.
	let chatsActive = $derived(!panelOpen() || uiStore.activeOverlay === 'chats');

	// From a panel, Chats lowers it and shows what was under it, the open chat included;
	// otherwise it goes back to Home.
	function chats() {
		if (panelOpen() && uiStore.activeOverlay !== 'chats') void closeAllPanels();
		else void goHome();
	}
</script>

<nav class="nav-pill surface-float" aria-label="Main">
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
		class:is-active={toolOpen()}
		aria-label="Tools"
		aria-haspopup="dialog"
		aria-expanded={toolsOpen}
		title="Tools"
		onclick={() => (toolsOpen = true)}
	>
		<Icon name="sliders" class="w-[1.3rem] h-[1.3rem]" />
		{#if toolsNeedLook()}<span class="nav-pill-dot" aria-hidden="true"></span>{/if}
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

<ToolsSheet open={toolsOpen} onClose={() => (toolsOpen = false)} />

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

</style>
