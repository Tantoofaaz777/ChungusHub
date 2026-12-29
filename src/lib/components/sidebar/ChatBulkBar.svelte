<!-- The picking bar: count and scope on the left, the one destructive action on the
     right. It replaces nothing above it, so the search and the filters keep working
     while a selection is being built across several queries. -->
<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';

	interface Props {
		selectedCount: number;
		/** How many chats "All" picks. */
		visibleCount: number;
		allVisibleSelected: boolean;
		selectAllVisible: () => void;
		clearSelection: () => void;
		requestDelete: () => void;
		/** Leaves selection, for a surface with no button of its own that does. */
		done?: () => void;
	}

	let { selectedCount, visibleCount, allVisibleSelected, selectAllVisible, clearSelection, requestDelete, done }: Props = $props();
</script>

<div class="chats-bulk">
	<span class="chats-bulk-count"><b>{selectedCount}</b> selected</span>
	<button
		type="button"
		class="chats-bulk-link"
		onclick={selectAllVisible}
		disabled={allVisibleSelected}
	>
		All ({visibleCount})
	</button>
	<button
		type="button"
		class="chats-bulk-link"
		onclick={clearSelection}
		disabled={selectedCount === 0}
	>
		None
	</button>
	{#if done}
		<button type="button" class="chats-bulk-link" onclick={done}>Cancel</button>
	{/if}
	<div class="chats-bulk-spacer"></div>
	<button
		type="button"
		class="chats-bulk-delete"
		onclick={requestDelete}
		disabled={selectedCount === 0}
	>
		<Icon name="trash" class="w-3.5 h-3.5" />
		Delete {selectedCount}
	</button>
</div>

<style>
	.chats-bulk {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.6rem;
		padding: 0.4rem 0.5rem;
		border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
		border-radius: var(--radius-lg);
		background: color-mix(in srgb, var(--color-accent) 9%, transparent);
		font-family: var(--font-ui);
		font-size: 0.75rem;
	}

	.chats-bulk-count {
		color: var(--color-text-secondary);
	}
	.chats-bulk-count b {
		color: var(--color-text-primary);
		font-weight: 600;
	}

	.chats-bulk-link {
		color: var(--color-text-muted);
		cursor: pointer;
		transition: color 120ms ease;
	}
	.chats-bulk-link:hover:not(:disabled) {
		color: var(--color-text-primary);
	}
	.chats-bulk-link:disabled {
		opacity: 0.45;
		cursor: default;
	}

	.chats-bulk-spacer {
		flex: 1;
	}

	.chats-bulk-delete {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.25rem 0.6rem;
		border: 1px solid color-mix(in srgb, var(--color-error) 38%, transparent);
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-error) 9%, transparent);
		color: var(--color-error);
		font-weight: 600;
		cursor: pointer;
		transition: background-color 120ms ease, border-color 120ms ease;
	}
	.chats-bulk-delete:hover:not(:disabled) {
		border-color: color-mix(in srgb, var(--color-error) 60%, transparent);
		background: color-mix(in srgb, var(--color-error) 16%, transparent);
	}
	.chats-bulk-delete:disabled {
		opacity: 0.45;
		cursor: default;
	}
</style>
