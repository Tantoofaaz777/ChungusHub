<script lang="ts">
	/**
	 * What fills the next prompt, against the room the connection leaves for it: the context
	 * size less the tokens held back for the reply. Opened from the composer's ring.
	 */
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { promptTokensStore as tokens } from '#lib/stores/promptTokens.svelte.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();

	let draft = $derived(tokens.input ?? 0);
	let used = $derived(tokens.total + draft);
	let free = $derived(Math.max(0, tokens.limit - used));
	// With no known limit the shares are of the prompt itself.
	let whole = $derived(tokens.limit || used);
	let rows = $derived([
		{ label: 'Chat', value: tokens.chatTokens, color: '#3b82f6', title: 'Conversation history included in the prompt' },
		{ label: 'Context', value: tokens.context, color: '#f97316', title: 'Persona, characters, lorebook, steering & preset controls' },
		{ label: 'Memory', value: tokens.memory, color: '#10b981', title: 'Chat memory: the chapters in play on this branch' },
		{ label: 'Preset', value: tokens.preset, color: '#d99a00', title: 'System instructions & format from your preset' },
		...(draft > 0 ? [{ label: 'Your message', value: draft, color: 'var(--color-text-muted)', title: 'What is typed and not yet sent' }] : [])
	]);

	function share(value: number): string {
		return whole ? `${((value / whole) * 100).toFixed(1)}%` : '0.0%';
	}
</script>

{#snippet line(label: string, color: string, value: number, title?: string)}
	<li {title}>
		<span class="dot" style:background={color}></span>
		<span>{label}</span>
		<span class="value">{tokens.loading ? '…' : value.toLocaleString()}</span>
		<span class="share">{tokens.loading ? '…' : share(value)}</span>
	</li>
{/snippet}

<Dialog {open} {onClose} title="Context Window" size="sm" placement="center">
	<div class="context-window">
		<div class="totals">
			{#if tokens.limit}
				<span class="used">{tokens.loading ? '…' : `${Math.round((used / tokens.limit) * 100)}% used`}</span>
				<span class="limit">{tokens.loading ? '…' : `~${used.toLocaleString()} / ${tokens.limit.toLocaleString()}`}</span>
			{:else}
				<span class="used">{tokens.loading ? '…' : `~${used.toLocaleString()} tokens`}</span>
				<span class="limit">No connection, so no limit</span>
			{/if}
		</div>
		<div class="bar" aria-hidden="true">
			{#each rows as row (row.label)}
				{#if row.value > 0}
					<div style:background={row.color} style:width={`${whole ? (row.value / whole) * 100 : 0}%`}></div>
				{/if}
			{/each}
		</div>
		<ul class="option-card">
			{#each rows as row (row.label)}
				{@render line(row.label, row.color, row.value, row.title)}
			{/each}
			{#if tokens.limit}
				{@render line('Free space', 'var(--color-border-raised)', free)}
			{/if}
		</ul>
		{#if tokens.limit && tokens.warning}
			<p class={['warning', { over: tokens.overBudget }]} role="status">
				<Icon name="warning" class="w-3.5 h-3.5 shrink-0" />{tokens.warning}
			</p>
		{/if}
		<p class="foot">{#if tokens.model}Estimated for <b>{tokens.model}</b>, auto-calibrated from real usage.{:else}Estimate: calibrates from real usage.{/if}</p>
	</div>
</Dialog>

<style>
	.context-window {
		font-family: var(--font-ui);
		font-variant-numeric: tabular-nums;
	}

	.totals {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.25rem 1rem;
		margin-bottom: 0.55rem;
	}

	.used {
		color: var(--color-text-primary);
		font-size: 1.05rem;
	}

	.limit {
		color: var(--color-text-muted);
		font-size: 0.875rem;
	}

	/* A bar past the limit is clipped: the figures above say by how much. */
	.bar {
		display: flex;
		gap: 2px;
		height: 0.5rem;
		overflow: hidden;
		border-radius: 999px;
		background: var(--color-bg-tertiary);
		margin-bottom: 0.7rem;
	}

	.bar div {
		flex-shrink: 0;
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		padding: 0.4rem 0;
		color: var(--color-text-secondary);
		font-size: 0.875rem;
	}

	.dot {
		flex-shrink: 0;
		width: 0.65rem;
		height: 0.65rem;
		border-radius: 3px;
	}

	.value {
		margin-left: auto;
	}

	.share {
		width: 3.5rem;
		text-align: right;
		color: var(--color-text-primary);
	}

	.warning {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		margin: 0.6rem 0 0;
		padding: 0.4rem 0.5rem;
		border-radius: var(--radius-md);
		color: var(--color-warning);
		background: color-mix(in srgb, var(--color-warning) 12%, transparent);
		font-size: 0.75rem;
	}

	.warning.over {
		color: var(--color-error);
		background: color-mix(in srgb, var(--color-error) 12%, transparent);
	}

	.foot {
		margin: 0.7rem 0 0;
		color: var(--color-text-muted);
		font-size: 0.7rem;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}

	:global(.dialog-panel--ground) ul {
		padding: 0.25rem 0.875rem;
	}
</style>
