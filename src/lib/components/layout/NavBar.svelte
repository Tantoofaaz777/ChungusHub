<script lang="ts">
	/**
	 * The app's navigation: a bar along the top edge of the touch layout, a rail down the side
	 * of a desktop (Settings → Interface picks the side). One list for both. Prompt Debug holds
	 * the first end, Settings the last, and the Library's shelves, the preset's two screens and
	 * the chat's panels sit between them; the rail adds Home, which touch reaches from Chat
	 * actions. Icons only, though Settings → Interface can name each one on the rail. A second tap on the lit one closes it, back to whatever was
	 * underneath. Preset Controls, Threads and Memory open only over a chat.
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import { uiStore, type LibraryTab, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { desktopLayoutStore } from '#lib/stores/desktop-layout.svelte.ts';
	import { shortcutLabel } from '#lib/components/ui/ShortcutsSheet.svelte';
	import { builderOpen, flushPanels, goHome, panelOpen, toggleSettingsTab } from './nav-actions.ts';

	// `short` is what the rail writes under an icon whose full name would not fit there.
	type Item = { label: string; short?: string; icon: IconName; active: boolean; disabled?: boolean; shortcut?: string; act: () => void };

	let rail = $derived(viewport.desktopLayout);
	let labelled = $derived(rail && desktopLayoutStore.labels);

	// Home counts as no chat, even with one still loaded beneath it.
	let chatOpen = $derived(!!chatStore.activeChatId && !uiStore.welcomeOpen);

	/** The open screen's lines are drawn heavier, so it is not told by colour alone. */
	const OPEN_STROKE = 2.5;

	// The Library's three shelves each have a button of their own.
	function shelf(tab: LibraryTab, label: string, icon: IconName): Item {
		const active = uiStore.libraryOpen && uiStore.libraryTab === tab;
		return { label, icon, active, act: () => {
			if (active) return uiStore.closeLibrary();
			uiStore.setLibraryTab(tab, flushPanels);
			if (uiStore.libraryTab === tab) uiStore.openLibrary(flushPanels);
		} };
	}

	function panel(overlay: OverlayType, label: string, icon: IconName): Item {
		const active = uiStore.activeOverlay === overlay;
		// One already up stays pressable, or it could not be closed.
		return { label, icon, active, disabled: !chatOpen && !active, act: () => uiStore.toggleOverlay(overlay, flushPanels) };
	}

	// The builder is a settings page with a button of its own, which is the one it lights.
	function builder(): Item {
		const active = builderOpen();
		return { label: 'Prompt Builder', short: 'Builder', icon: 'promptBuilder', active, act: () => {
			if (active) uiStore.closeSettings();
			else uiStore.openBuilder(flushPanels, true);
		} };
	}

	let settings = $derived<Item>({ label: 'Settings', icon: 'settings', active: uiStore.settingsOpen && !builderOpen(), shortcut: ',', act: toggleSettingsTab });
	let home = $derived<Item>({ label: 'Home', icon: 'home', active: uiStore.welcomeOpen && !panelOpen(), act: goHome });
	let middle = $derived<Item[]>([
		shelf('characters', 'Characters', 'usersPair'),
		shelf('lorebooks', 'Lorebooks', 'bookOpen'),
		shelf('personas', 'Personas', 'face'),
		{ ...panel('presetControls', 'Preset Controls', 'slidersH'), short: 'Controls' },
		builder(),
		panel('threads', 'Threads', 'threads'),
		panel('memory', 'Memory', 'brain')
	]);
	let debug = $derived<Item>({ label: 'Prompt Debug', short: 'Debug', icon: 'bug', active: uiStore.debugPanelOpen, act: () => uiStore.toggleDebugPanel(flushPanels) });

	// A finger acts as it lands: waiting for it to lift held every screen back by as long as the
	// press lasted. The click that follows is spent; a mouse or a keyboard still acts on click.
	let actedOnPress = false;
	function press(event: PointerEvent, item: Item) {
		actedOnPress = event.pointerType === 'touch' && event.isPrimary && !item.disabled;
		if (actedOnPress) item.act();
	}
	function click(event: MouseEvent, item: Item) {
		// A keyboard's click carries no count, so it is never taken for the finger's.
		const spent = actedOnPress && event.detail !== 0;
		actedOnPress = false;
		if (!spent) item.act();
	}

	// Memory says how it stands (working, behind, failing) where it has something to report.
	let memoryStanding = $derived(memoryStore.standing);
	function titleFor(item: Item): string {
		if (item.icon === 'brain' && memoryStanding.kind !== 'idle') return `${item.label} · ${memoryStanding.label}`;
		return rail && item.shortcut ? `${item.label} (${shortcutLabel(item.shortcut)})` : item.label;
	}
	// A hover bubble that only repeats the name written beside the icon is left out.
	function hoverFor(item: Item): string | undefined {
		const title = titleFor(item);
		return labelled && title === (item.short ?? item.label) ? undefined : title;
	}
</script>

{#snippet button(item: Item)}
	<button
		type="button"
		class={['nav-bar-btn', { 'is-active': item.active }]}
		aria-label={titleFor(item)}
		title={hoverFor(item)}
		aria-pressed={item.active}
		disabled={item.disabled}
		onpointerdown={(event) => press(event, item)}
		onclick={(event) => click(event, item)}
	>
		<span class="nav-bar-mark">
			{#if item.icon === 'brain'}
				<MemoryNavStatus icon={item.icon} strokeWidth={item.active ? OPEN_STROKE : undefined} />
			{:else}
				<Icon name={item.icon} strokeWidth={item.active ? OPEN_STROKE : undefined} class="w-3.5 h-3.5" />
			{/if}
		</span>
		{#if labelled}<span class="nav-bar-label">{item.short ?? item.label}</span>{/if}
	</button>
{/snippet}

<!-- The rescue would click a second time what the press has already done. -->
<nav class={['nav-bar', { 'is-rail': rail, 'has-labels': labelled }]} aria-label="Main" data-no-tap-rescue>
	{@render button(debug)}
	<div class="nav-bar-middle">
		{#each middle as item (item.label)}
			{@render button(item)}
		{/each}
	</div>
	{#if rail}{@render button(home)}{/if}
	{@render button(settings)}
</nav>

<style>
	.nav-bar {
		position: relative;
		z-index: 80;
		flex: none;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 0.25rem;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-bg-secondary);
		/* Nothing here scrolls, so a thumb that slides on its way down is not the start of
		   one: the browser is told not to read it as a pan. */
		touch-action: none;
	}

	/* The seven in the middle share what the two ends leave, up to a comfortable width each, so
	   all nine fit the narrowest phone. */
	.nav-bar-middle {
		flex: 1;
		min-width: 0;
		display: flex;
		justify-content: center;
	}

	.nav-bar-btn {
		/* Anchors the Memory button's status mark. */
		position: relative;
		flex: 0 1 2.75rem;
		min-width: 0;
		height: 2.75rem;
		display: grid;
		place-items: center;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-text-secondary);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	/* The two ends keep their width; only the middle gives way. */
	.nav-bar > .nav-bar-btn {
		flex: none;
		width: 2.5rem;
	}

	.nav-bar-mark {
		display: grid;
		place-items: center;
	}

	.nav-bar-mark :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	.nav-bar-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	/* The open screen's button is told by accent ink and a heavier line. */
	.nav-bar-btn.is-active {
		color: var(--color-accent);
	}

	@media (hover: hover) {
		.nav-bar-btn:hover:not(:disabled):not(.is-active) {
			color: var(--color-text-primary);
		}
	}

	/* The rail: the same bar stood on end. A short window scrolls it. */
	.nav-bar.is-rail {
		flex-direction: column;
		width: 3.25rem;
		padding: 0.4rem 0;
		border-bottom: 0;
		border-right: 1px solid var(--color-border-subtle);
		overflow-y: auto;
		scrollbar-width: none;
	}

	:global(.desktop-right) .nav-bar.is-rail {
		border-right: 0;
		border-left: 1px solid var(--color-border-subtle);
	}

	.is-rail .nav-bar-middle {
		flex: 1 0 auto;
		flex-direction: column;
		align-items: stretch;
		width: 100%;
	}

	.nav-bar.is-rail .nav-bar-btn {
		flex: none;
		width: 100%;
		height: 2.65rem;
	}

	.is-rail .nav-bar-mark :global(svg) {
		width: 1.3rem;
		height: 1.3rem;
	}

	/* The rail scrolls, so a ring drawn outside a button would be clipped away. */
	.is-rail .nav-bar-btn:focus-visible {
		outline-offset: -2px;
	}

	/* Named: the rail widens a little and each icon sits over its name. */
	.nav-bar.is-rail.has-labels {
		width: 4.75rem;
	}

	.nav-bar.is-rail.has-labels .nav-bar-btn {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.3rem;
		height: 3.4rem;
		padding-inline: 0.15rem;
	}

	/* The memory mark keeps to the icon's corner, not the far end of the row. */
	.has-labels .nav-bar-mark {
		position: relative;
		flex: none;
	}

	.has-labels .nav-bar-mark :global(.mem-status) {
		inset: -0.4rem -0.5rem;
	}

	.nav-bar-label {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		font-weight: 500;
	}
</style>
