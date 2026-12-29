<script lang="ts">
	import RetainedView from '#lib/components/ui/RetainedView.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import CharacterLibraryView from './CharacterLibraryView.svelte';
	import PersonasView from './PersonasView.svelte';
	import LorebooksView from '#lib/components/lorebook/LorebooksView.svelte';

	// Visited shelves retain filters and scroll. Only the visible shelf owns panel activity.
	// The navigation bar names the shelves and switches between them.
	let tab = $derived(uiStore.libraryTab);
	let heading = $derived(
		tab === 'characters'
			? { name: 'Characters', count: characterLibraryStore.characters.length }
			: tab === 'personas'
				? { name: 'Personas', count: characterLibraryStore.personas.length }
				: { name: 'Lorebooks', count: lorebookStore.books.length }
	);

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
	{:else}
		<!-- The flow's banner names the panel while it stands, so the two never stack. -->
		<header class="overlay-header library-head">
			<h2 class="overlay-title">{heading.name}</h2>
			<span class="overlay-count">{heading.count}</span>
		</header>
	{/if}

	<div class="flex-1 min-h-0">
		<RetainedView active={tab === 'characters'} fades><CharacterLibraryView /></RetainedView>
		<RetainedView active={tab === 'personas'} fades><PersonasView /></RetainedView>
		<RetainedView active={tab === 'lorebooks'} fades><LorebooksView /></RetainedView>
	</div>
</div>

<style>
	.library-host {
		container-type: inline-size;
	}

	/* The name and the search below it read as one block, the rule falling under both. */
	.library-head {
		justify-content: center;
		gap: 0.5rem;
		min-height: 0;
		padding: 0.75rem 0.8rem 0;
		border-bottom: 0;
	}

	/* New chat flow banner: an accent-tinted strip above the shelf that names the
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

	@container (min-width: 640px) {
		.library-flow {
			padding: 0.5rem 1.5rem;
		}
	}
</style>
