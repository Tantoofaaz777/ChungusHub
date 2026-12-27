<script lang="ts">
	/**
	 * Everything behind the touch composer's +: what the chat is running on, the tools that
	 * work on the next message, and the chat's own actions. Holding a tool reorders them.
	 * The chat header's "…" is drawn by it too, with actions alone (ChatMoreSheet).
	 */
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import { longPressButtons } from '#lib/actions/longPress.ts';

	interface Row { label: string; icon: IconName; run: () => void; disabled?: boolean; title?: string; hint?: string }
	interface Tool extends Row { id: string; active?: boolean }

	interface Props {
		title?: string;
		open: boolean;
		onClose: () => void;
		setup?: { id: string; label: string; value: string; icon: IconName; run: () => void }[];
		tools?: Tool[];
		actions: Row[][];
		onAction: (row: Row) => void;
		onHoldTools?: () => void;
	}

	let { title = 'Reply and tools', open, onClose, setup = [], tools = [], actions, onAction, onHoldTools = () => {} }: Props = $props();

	function pick(run: () => void) {
		onClose();
		run();
	}
</script>

<Dialog {open} {onClose} {title} titleAlign="left" placement="bottom" bare>
	<div class="sheet panel-scroll">
		{#if setup.length}
		<div class="sheet-setup">
			{#each setup as item (item.id)}
				<button type="button" class="sheet-chip" onclick={() => pick(item.run)}>
					<Icon name={item.icon} class="w-4 h-4 shrink-0 text-accent" />
					<span class="sheet-chip-label">{item.label}</span>
					<span class="sheet-chip-value">{item.value}</span>
				</button>
			{/each}
		</div>
		{/if}

		{#if tools.length}
		<div class="sheet-card" {@attach longPressButtons(onHoldTools)}>
			{#each tools as tool (tool.id)}
				<button type="button" class="sheet-row" disabled={tool.disabled} onclick={() => pick(tool.run)}>
					<Icon name={tool.icon} class="w-5 h-5 shrink-0" />
					<span class="sheet-row-text">
						<span class="sheet-row-name">{tool.label}</span>
						<span class="sheet-row-hint">{tool.hint}</span>
					</span>
					{#if tool.active}<span class="sheet-on">On</span>{/if}
				</button>
			{/each}
		</div>
		{/if}

		{#each actions as group, index (index)}
			<div class="sheet-card">
				{#each group as row (row.label)}
					<button type="button" class="sheet-row" disabled={row.disabled} title={row.title}
						onclick={() => { onClose(); onAction(row); }}>
						<Icon name={row.icon} class="w-5 h-5 shrink-0" />
						<span class="sheet-row-text">
							<span class="sheet-row-name">{row.label}</span>
							{#if row.hint}<span class="sheet-row-hint">{row.hint}</span>{/if}
						</span>
					</button>
				{/each}
			</div>
		{/each}
	</div>
</Dialog>

<style>
	.sheet {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		padding: 0.25rem 0.9rem calc(1rem + env(safe-area-inset-bottom, 0px));
		font-family: var(--font-ui);
	}

	.sheet > * {
		flex-shrink: 0;
	}

	.sheet-setup {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}

	.sheet-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		max-width: 100%;
		min-height: 2.6rem;
		padding: 0 0.65rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
		font-size: 0.8125rem;
	}

	.sheet-chip-label {
		color: var(--color-text-muted);
	}

	.sheet-chip-value {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.sheet-card {
		display: flex;
		flex-direction: column;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		overflow: clip;
		background: var(--color-bg-tertiary);
	}

	.sheet-row {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		min-height: 3rem;
		padding: 0.55rem 0.85rem;
		text-align: left;
		color: var(--color-text-primary);
	}

	.sheet-row + .sheet-row {
		border-top: 1px solid var(--color-border-subtle);
	}

	.sheet-row:disabled {
		color: var(--color-text-muted);
		/* A hold still reaches the card, to reorder. */
		pointer-events: none;
	}

	.sheet-row-text {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
	}

	.sheet-row-name {
		font-size: 0.875rem;
		font-weight: 600;
	}

	.sheet-row-hint {
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.sheet-on {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-accent);
	}
</style>
