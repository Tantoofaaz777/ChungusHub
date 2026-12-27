<script lang="ts">
	/** How full the context window is, as a ring. The draft being typed counts too. */
	import { promptTokensStore as tokens } from '#lib/stores/promptTokens.svelte.ts';

	/** The larger form, with the share written inside. */
	let { labelled = false }: { labelled?: boolean } = $props();

	let used = $derived(tokens.total + (tokens.input ?? 0));
	// No connection means no known limit: the track alone, and no alarm.
	let filled = $derived(tokens.limit && !tokens.loading ? Math.min(100, (used / tokens.limit) * 100) : 0);
	let tone = $derived(!tokens.limit ? 'var(--color-accent)'
		: tokens.overBudget ? 'var(--color-error)'
		: tokens.trimmedMessages > 0 ? 'var(--color-warning)'
		: 'var(--color-accent)');
</script>

<svg viewBox="0 0 24 24" class={labelled ? 'w-9 h-9' : 'w-4 h-4'} fill="none" stroke-width={labelled ? 2 : 3} aria-hidden="true">
	<circle cx="12" cy="12" r="9" stroke="var(--color-border-raised)" />
	{#if filled > 0}
		<circle cx="12" cy="12" r="9" stroke={tone} stroke-linecap="round" pathLength="100"
			stroke-dasharray="{filled} 100" transform="rotate(-90 12 12)" />
	{/if}
	{#if labelled}
		<text x="12" y="14.2" text-anchor="middle" font-size="6.2" font-weight="700" fill="var(--color-text-primary)">{Math.round(filled)}%</text>
	{/if}
</svg>
