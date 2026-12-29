<script lang="ts">
	/**
	 * The touch layout's navigation: one bar along the top edge (the desktop uses the
	 * TitleBar rail instead). Prompt Debug holds the left end, Settings the right, and the
	 * Library's shelves, the preset's two screens and the chat's panels sit between them. Icons only. A second
	 * tap on the lit one closes it, back to whatever was underneath. Preset Controls, Threads and
 * Memory open only over a chat.
	 */
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import MemoryNavStatus from '#lib/components/memory/MemoryNavStatus.svelte';
	import { uiStore, type LibraryTab, type OverlayType } from '#lib/stores/ui.svelte.ts';
	import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { builderOpen, flushPanels, toggleSettingsTab } from './nav-actions.ts';

	type Item = { label: string; icon: IconName; active: boolean; disabled?: boolean; act: () => void };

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
		return { label: 'Prompt Builder', icon: 'promptBuilder', active, act: () => {
			if (active) uiStore.closeSettings();
			else uiStore.openBuilder(flushPanels, true);
		} };
	}

	let settings = $derived<Item>({ label: 'Settings', icon: 'settings', active: uiStore.settingsOpen && !builderOpen(), act: toggleSettingsTab });
	let middle = $derived<Item[]>([
		shelf('characters', 'Characters', 'usersPair'),
		shelf('lorebooks', 'Lorebooks', 'bookOpen'),
		shelf('personas', 'Personas', 'face'),
		panel('presetControls', 'Preset Controls', 'slidersH'),
		builder(),
		panel('threads', 'Threads', 'threads'),
		panel('memory', 'Memory', 'brain')
	]);
	let debug = $derived<Item>({ label: 'Prompt Debug', icon: 'bug', active: uiStore.debugPanelOpen, act: () => uiStore.toggleDebugPanel(flushPanels) });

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
		if (item.icon !== 'brain' || memoryStanding.kind === 'idle') return item.label;
		return `${item.label} · ${memoryStanding.label}`;
	}
</script>

{#snippet button(item: Item)}
	<button
		type="button"
		class={['top-bar-btn', { 'is-active': item.active }]}
		aria-label={titleFor(item)}
		title={titleFor(item)}
		aria-pressed={item.active}
		disabled={item.disabled}
		onpointerdown={(event) => press(event, item)}
		onclick={(event) => click(event, item)}
	>
		<span class="top-bar-mark">
			{#if item.icon === 'brain'}
				<MemoryNavStatus icon={item.icon} strokeWidth={item.active ? OPEN_STROKE : undefined} />
			{:else}
				<Icon name={item.icon} strokeWidth={item.active ? OPEN_STROKE : undefined} class="w-3.5 h-3.5" />
			{/if}
		</span>
	</button>
{/snippet}

<!-- The rescue would click a second time what the press has already done. -->
<nav class="top-bar" aria-label="Main" data-no-tap-rescue>
	{@render button(debug)}
	<div class="top-bar-middle">
		{#each middle as item (item.label)}
			{@render button(item)}
		{/each}
	</div>
	{@render button(settings)}
</nav>

<style>
	.top-bar {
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
	.top-bar-middle {
		flex: 1;
		min-width: 0;
		display: flex;
		justify-content: center;
	}

	.top-bar-btn {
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
	.top-bar > .top-bar-btn {
		flex: none;
		width: 2.5rem;
	}

	.top-bar-mark {
		display: grid;
		place-items: center;
	}

	.top-bar-mark :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	.top-bar-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	/* The open screen's button is told by accent ink and a heavier line. */
	.top-bar-btn.is-active {
		color: var(--color-accent);
	}
</style>
