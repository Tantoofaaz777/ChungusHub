<script lang="ts">
	import { onMount } from 'svelte';

	// Tells the Android app this menu came or went, so the strip under it can match.
	onMount(() => {
		const announce = () => window.dispatchEvent(new Event('chungus-bottom-bar'));
		announce();
		return () => queueMicrotask(announce);
	});
	/**
	 * The touch layout's navigation: a bar docked to the bottom edge (the desktop uses the
	 * TitleBar rail instead). Four destinations, each an icon over its name (Settings →
	 * Interface can leave the names out): Chats (Home, or
	 * the chat you were in), Characters, Lorebooks, Personas and Settings. The
	 * chat-area panels belong to a chat and live behind the chat header's menu. Left out
	 * under an open chat while the keyboard is up (AppShell).
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { uiStore, type LibraryTab } from '#lib/stores/ui.svelte.ts';
	import { themeStore } from '#lib/stores/theme.svelte.ts';
	import { closeAllPanels, flushPanels, goHome, panelOpen, toggleSettingsTab } from './nav-actions.ts';

	// Chats is where you are whenever nothing covers Home, and on the Chats browser.
	let chatsActive = $derived(!panelOpen() || uiStore.activeOverlay === 'chats');

	// From a panel, Chats lowers it and shows what was under it, the open chat included;
	// otherwise it goes back to Home.
	function chats() {
		if (panelOpen() && uiStore.activeOverlay !== 'chats') void closeAllPanels();
		else void goHome();
	}

	// The Library's three shelves each have a tab of their own; tapping the lit one closes it.
	function shelf(tab: LibraryTab, label: string, icon: IconName): Item {
		const active = uiStore.libraryOpen && uiStore.libraryTab === tab;
		return { label, icon, active, act: () => {
			if (active) return uiStore.closeLibrary();
			uiStore.setLibraryTab(tab, flushPanels);
			if (uiStore.libraryTab === tab) uiStore.openLibrary(flushPanels);
		} };
	}

	type Item = { label: string; icon: IconName; active: boolean; act: () => void };
	let items = $derived<Item[]>([
		{ label: 'Chats', icon: 'chat', active: chatsActive, act: chats },
		shelf('characters', 'Characters', 'usersPair'),
		shelf('lorebooks', 'Lorebooks', 'bookOpen'),
		shelf('personas', 'Personas', 'face'),
		{ label: 'Settings', icon: 'settings', active: uiStore.settingsOpen, act: toggleSettingsTab }
	]);
</script>

<nav class={['nav-bar', { 'has-labels': themeStore.appearance.navBarLabels }]} aria-label="Main">
	{#each items as item (item.label)}
		<button
			type="button"
			class={['nav-bar-btn', { 'is-active': item.active }]}
			aria-current={item.active ? 'page' : undefined}
			onclick={item.act}
		>
			<span class="nav-bar-mark"><Icon name={item.icon} solid={item.active} class="w-[1.3rem] h-[1.3rem]" /></span>
			<!-- Hidden from sight only: it stays the button's accessible name. -->
			<span class={['nav-bar-label', { 'sr-only': !themeStore.appearance.navBarLabels }]}>{item.label}</span>
		</button>
	{/each}
</nav>

<style>
	/* In the shell's flow, under the app body, so everything above simply ends on it. */
	.nav-bar {
		position: relative;
		flex: none;
		/* Interface type, not the body's: the page body is set in the chat font. */
		font-family: var(--font-ui);
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1fr));
		/* No padding of its own: the buttons carry it, so the whole bar is hit area, edge to
		   edge and top to bottom. Padding here was a ring of dead space a thumb aiming low
		   or at the corners landed in, and a tab that did not answer. */
		padding: 0;
		border-top: 1px solid var(--color-border);
		background: var(--color-bg-secondary);
		/* Nothing here scrolls, so a thumb that slides on its way down is not the start of
		   one: measured on the phone, a few pixels of drift had the browser cancel the press
		   as a pan. A drift past its tap slop is the tap rescue's (services/tap-rescue). */
		touch-action: none;
	}

	.nav-bar-btn {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
		padding: 0.625rem 0 calc(0.625rem + env(safe-area-inset-bottom, 0px));
		border: 0;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	/* The current tab is told by its filled glyph and accent ink. */
	.nav-bar-mark {
		display: grid;
		place-items: center;
		width: 3.75rem;
		height: 1.875rem;
		border-radius: 999px;
	}

	.nav-bar-label {
		font-size: 0.75rem;
		font-weight: 500;
		line-height: 1;
	}

	/* With names under the glyphs the two stack, so each is drawn closer to keep the bar low. */
	.has-labels .nav-bar-btn {
		gap: 0.125rem;
		padding: 0.375rem 0 calc(0.375rem + env(safe-area-inset-bottom, 0px));
	}

	.has-labels .nav-bar-mark {
		height: 1.5rem;
	}

	.has-labels .nav-bar-label {
		font-size: 0.6875rem;
	}

	.nav-bar-btn.is-active {
		color: var(--color-accent);
	}

	.nav-bar-btn {
		transition: color 200ms ease;
	}

	.nav-bar-btn.is-active .nav-bar-label {
		font-weight: 600;
	}
</style>
