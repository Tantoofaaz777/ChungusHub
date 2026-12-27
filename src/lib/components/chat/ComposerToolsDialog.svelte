<script lang="ts">
	/**
	 * The order of the touch composer's buttons, as a list to drag. Opened by holding one of
	 * them; each drop saves at once.
	 */
	import { dragHandle, TRIGGERS, type DndEvent } from 'svelte-dnd-action';
	import { fromAction } from 'svelte/attachments';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { dragZone } from '#lib/actions/dragZone.ts';
	import type { ComposerToolId } from '#shared/composer-tools.ts';

	type Row = { id: ComposerToolId; label: string; icon: IconName };

	let { open, tools, onReorder, onReset, onClose }: {
		open: boolean;
		/** The buttons on screen, in order. */
		tools: Row[];
		onReorder: (ids: ComposerToolId[]) => void;
		onReset: () => void;
		onClose: () => void;
	} = $props();

	// The rows as drawn. The drag library moves them here; the order is saved on drop.
	let list = $state<Row[]>([]);
	let dragging = $state(false);
	$effect(() => { if (!dragging) list = [...tools]; });

	const flipDurationMs = 200;

	function consider(event: CustomEvent<DndEvent<Row>>) {
		dragging = event.detail.info.trigger !== TRIGGERS.DRAG_STOPPED;
		list = event.detail.items;
	}

	function finalize(event: CustomEvent<DndEvent<Row>>) {
		list = event.detail.items;
		onReorder(list.map((row) => row.id));
		dragging = false;
	}
</script>

<Dialog {open} {onClose} title="Reorder buttons" size="sm" placement="center" sheet>
	<div class="tool-list" {@attach dragZone(() => ({ items: list, type: 'composer-tools', flipDurationMs, dropTargetStyle: {} }))}
		onconsider={consider} onfinalize={finalize}>
		{#each list as row (row.id)}
			<!-- The handle fills the row but sits inside it: the zone's own item listener has
			     to hear the press after the handle has armed the drag. -->
			<div class="tool-row">
				<div class="tool-handle" {@attach fromAction(dragHandle)} aria-label="Drag to reorder {row.label}">
					<Icon name={row.icon} class="w-4 h-4 shrink-0" />
					<span class="tool-name">{row.label}</span>
					<span class="tool-grip"><Icon name="menu" class="w-4 h-4" strokeWidth={1.5} /></span>
				</div>
			</div>
		{/each}
	</div>
	<button type="button" class="link-btn tool-reset" onclick={onReset}>Restore default order</button>
</Dialog>

<style>
	.tool-list {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
		/* The drag library focuses the list on a press; the lifted row is the feedback. */
		outline: none;
	}

	.tool-handle {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		min-height: 2.75rem;
		padding: 0 0.75rem;
		border-radius: var(--radius-md);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 0.875rem;
		user-select: none;
		touch-action: none;
		cursor: grab;
	}

	.tool-row {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
	}

	.tool-name {
		flex: 1;
	}

	.tool-grip {
		display: inline-flex;
		color: var(--color-text-muted);
	}

	.tool-reset {
		display: block;
		margin: 0.75rem 0 0 auto;
		font-size: 0.72rem;
	}
</style>
