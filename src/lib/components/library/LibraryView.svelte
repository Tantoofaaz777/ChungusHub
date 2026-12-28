<script lang="ts">
	import RetainedView from '#lib/components/ui/RetainedView.svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import CharacterLibraryView from './CharacterLibraryView.svelte';
	import PersonasView from './PersonasView.svelte';
	import LorebooksView from '#lib/components/lorebook/LorebooksView.svelte';
	import type { LibraryTab } from '#lib/stores/ui.svelte.ts';

	// Visited shelves retain filters and scroll. Only the visible shelf owns panel activity.
	let tab = $derived(uiStore.libraryTab);
	// In the desktop dock a new shelf slides in from the side of its tab, measured before the
	// shelves update so the arriving one reads the step that brought it. On touch it just
	// appears, like the screens under the top bar.
	let lastShelf: number | undefined;
	let step = 0;
	const shelfStep = () => step;
	const flush = () => lorebookStore.flush();

	const TABS: { id: LibraryTab; icon: IconName; label: string }[] = [
		{ id: 'characters', icon: 'usersPair', label: 'Characters' },
		{ id: 'lorebooks', icon: 'bookOpen', label: 'Lorebooks' },
		{ id: 'personas', icon: 'face', label: 'Personas' }
	];
	$effect.pre(() => {
		const index = TABS.findIndex((t) => t.id === tab);
		step = lastShelf === undefined ? 0 : Math.sign(index - lastShelf);
		lastShelf = index;
	});

	// The New chat flow rides this panel: a banner names the current step, picks in the
	// views drive uiStore's flow state, and leaving its two shelves ends it.
	let flowStep = $derived(uiStore.newChatStep);
	let flowCharacterName = $derived.by(() => {
		const id = uiStore.newChatCharacterId;
		if (!id) return null;
		return (
			characterLibraryStore.entries.find((e) => e.id === id)?.identity.name?.trim() || null
		);
	});
</script>

<div class="library-host flex flex-col h-full overflow-hidden">
	{#if flowStep}
		<div class="library-flow" role="status">
			<Icon name="sparkles" class="w-4 h-4" />
			<span class="library-flow-text">
				{#if flowStep === 'character'}
					New chat: choose a character
				{:else if uiStore.newChatTargetChatId}
					New chat{flowCharacterName ? ` with ${flowCharacterName}` : ''}: choose your persona
				{:else if flowCharacterName}
					New chat with {flowCharacterName}: choose your persona
				{:else}
					New chat: choose your persona
				{/if}
			</span>
			<button
				type="button"
				class="library-flow-cancel"
				onclick={() => uiStore.cancelNewChat()}
				aria-label={uiStore.newChatTargetChatId ? 'Cancel persona selection' : 'Cancel new chat'}
				title={uiStore.newChatTargetChatId ? 'Cancel persona selection' : 'Cancel new chat'}
			>
				<Icon name="close" class="w-3.5 h-3.5" />
			</button>
		</div>
	{/if}

	<!-- On touch the navigation bar names the shelves, so only the desktop dock switches here. -->
	{#if viewport.desktopLayout}
	<div class="library-switch">
		<div class="library-tabs" role="tablist" aria-label="Library sections">
			<!-- One capsule sliding under the tabs, so a change of shelf reads as it travelling. -->
			<span class="library-tab-indicator" style:--i={Math.max(TABS.findIndex((t) => t.id === tab), 0)} aria-hidden="true"></span>
			{#each TABS as item (item.id)}
				<button
					type="button"
					role="tab"
					aria-selected={tab === item.id}
					class={['library-tab-btn', { 'is-active-tint': tab === item.id }]}
					onclick={() => uiStore.setLibraryTab(item.id, flush)}
				>
					<Icon name={item.icon} class="w-4 h-4" strokeWidth={2} />
					<span class="library-tab-label">{item.label}</span>
				</button>
			{/each}
		</div>
	</div>
	{/if}

	<div class="flex-1 min-h-0">
		<RetainedView active={tab === 'characters'} enterFrom={viewport.desktopLayout ? shelfStep : undefined}><CharacterLibraryView /></RetainedView>
		<RetainedView active={tab === 'personas'} enterFrom={viewport.desktopLayout ? shelfStep : undefined}><PersonasView /></RetainedView>
		<RetainedView active={tab === 'lorebooks'} enterFrom={viewport.desktopLayout ? shelfStep : undefined}><LorebooksView /></RetainedView>
	</div>
</div>

<style>
	/* The host measures its own width so the tab row can match the browse
	   toolbar's horizontal rhythm (0.75rem in the dock, 1.5rem in the overlay). */
	.library-host {
		container-type: inline-size;
	}

	/* New chat flow banner: an accent-tinted strip above the tabs that names the
	   current step; the X cancels the flow and leaves the panel as a plain browse. */
	.library-flow {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.5rem 0.75rem;
		border-bottom: 1px solid color-mix(in srgb, var(--color-accent) 25%, transparent);
		background: color-mix(in srgb, var(--color-accent) 10%, transparent);
		color: var(--color-accent);
		font-family: var(--font-ui);
		font-size: 0.78rem;
		font-weight: 600;
	}

	.library-flow-text {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.library-flow-cancel {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 0.2rem;
		border-radius: var(--radius-sm);
		color: var(--color-text-muted);
		cursor: pointer;
		transition: color 120ms ease, background-color 120ms ease;
	}

	.library-flow-cancel:hover {
		color: var(--color-text-primary);
		background: color-mix(in srgb, var(--color-bg-tertiary) 70%, transparent);
	}

	/* Segmented pill switcher, the app's sub-tab language: a bordered, tinted track
	   holding three equal cells that fill the row, so the tabs sit centered instead of
	   hugging the left edge. */
	.library-switch {
		flex-shrink: 0;
		padding: 0.7rem 0.75rem;
		border-bottom: 1px solid var(--color-border-subtle);
	}

	.library-tabs {
		position: relative;
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.35rem;
		padding: 0.25rem;
		border: 1px solid var(--color-border-subtle);
		/* A pill holding pills: the 0.25rem inset keeps the two curves concentric. */
		border-radius: var(--radius-full);
		background: color-mix(in srgb, var(--color-bg-secondary) 40%, transparent);
	}

	/* Three cells share a row that is barely 340px wide in a narrow dock, so the glyphs come
	   back only once the panel can carry them beside the longest word. A truncated tab name
	   is the one thing this must never trade for them: the label IS the navigation. */
	.library-tab-btn :global(svg) {
		display: none;
	}

	.library-tab-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* A third of the row between the 0.25rem insets, stepping a cell plus the 0.35rem gap. */
	.library-tab-indicator {
		position: absolute;
		top: 0.25rem;
		bottom: 0.25rem;
		left: 0.25rem;
		width: calc((100% - 0.5rem - 0.7rem) / 3);
		border-radius: var(--radius-full);
		background: color-mix(in srgb, var(--color-accent) 9%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 38%, transparent);
		transform: translateX(calc(var(--i) * (100% + 0.35rem)));
		transition: transform 300ms cubic-bezier(0.2, 0, 0, 1);
		pointer-events: none;
	}

	.library-tab-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.4rem;
		min-width: 0;
		height: 2.1rem;
		padding: 0 0.5rem;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		color: var(--color-text-muted);
		font-family: var(--font-ui);
		font-size: 0.78rem;
		font-weight: 640;
		cursor: pointer;
		transition: color 200ms ease;
	}

	.library-tab-btn:hover {
		color: var(--color-text-primary);
	}

	/* The active shelf wears the accent glass, like the touch navigation bar's active tab:
	   accent ink over the sliding capsule. Scoped, after :hover, so the
	   shared .is-active-tint recipe (in a cascade layer) never paints a capsule of its own. */
	.library-tab-btn.is-active-tint {
		color: var(--color-accent);
		background: transparent;
		border-color: transparent;
	}

	@container (min-width: 27rem) {
		.library-tab-btn :global(svg) {
			display: block;
		}

		.library-tab-btn {
			padding: 0 0.6rem;
		}
	}

	@container (min-width: 640px) {
		.library-switch {
			padding: 0.7rem 1.5rem;
		}

		.library-flow {
			padding: 0.5rem 1.5rem;
		}
	}
</style>
