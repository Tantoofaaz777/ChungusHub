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
	 * the chat you were in), Library, Builder (Settings → Prompt Builder) and Settings. The
	 * chat-area panels belong to a chat and live behind the chat header's menu. Left out
	 * while a chat is on screen (AppShell, `inChat`), where the chat header carries the way
	 * back and the menu.
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { themeStore } from '#lib/stores/theme.svelte.ts';
	import { builderOpen, closeAllPanels, flushPanels, goHome, panelOpen, toggleBuilder, toggleSettingsTab } from './nav-actions.ts';

	// Chats is where you are whenever nothing covers Home, and on the Chats browser.
	let chatsActive = $derived(!panelOpen() || uiStore.activeOverlay === 'chats');
	let builderActive = $derived(builderOpen());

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
		{ label: 'Builder', icon: 'promptBuilder', active: builderActive, act: toggleBuilder },
		{ label: 'Settings', icon: 'settings', active: uiStore.settingsOpen && !builderActive, act: toggleSettingsTab }
	]);
	// The capsule is one element sliding under the four tabs, not one per tab, so a change of
	// tab reads as the capsule travelling there. Faded out when no tab is current.
	let activeIndex = $derived(items.findIndex((item) => item.active));
</script>

<nav class="nav-bar" aria-label="Main">
	<span class={['nav-bar-indicator', { 'is-hidden': activeIndex < 0 }]} style:--i={Math.max(activeIndex, 0)} aria-hidden="true"></span>
	{#each items as item (item.label)}
		<button
			type="button"
			class={['nav-bar-btn', { 'is-active': item.active }]}
			aria-current={item.active ? 'page' : undefined}
			onclick={item.act}
		>
			<span class="nav-bar-mark"><Icon name={item.icon} class="w-[1.3rem] h-[1.3rem]" /></span>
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
		grid-template-columns: repeat(4, minmax(0, 1fr));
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

	/* One column wide, sliding by whole columns; the capsule itself is drawn centred in it,
	   level with the icons (the button's top padding). */
	.nav-bar-indicator {
		position: absolute;
		top: 0.625rem;
		left: 0;
		width: 25%;
		height: 1.875rem;
		transform: translateX(calc(var(--i) * 100%));
		transition: transform 300ms cubic-bezier(0.2, 0, 0, 1), opacity 160ms ease;
		pointer-events: none;
	}

	.nav-bar-indicator::before {
		content: '';
		position: absolute;
		inset: 0;
		width: 3.75rem;
		margin-inline: auto;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent) 9%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 38%, transparent);
	}

	.nav-bar-indicator.is-hidden {
		opacity: 0;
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

	/* The indicator: a capsule behind the active icon. */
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
