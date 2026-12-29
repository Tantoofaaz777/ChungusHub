<script lang="ts">
	/** How full the context window is: a ring with the share written inside. The draft being
	 *  typed counts too. */
	import { promptTokensStore as tokens } from '#lib/stores/promptTokens.svelte.ts';

	let used = $derived(tokens.total + (tokens.input ?? 0));
	// No connection means no known limit: the track alone, and no alarm.
	let share = $derived(tokens.limit && !tokens.loading ? (used / tokens.limit) * 100 : null);
	let filled = $derived(Math.min(100, share ?? 0));
	let tone = $derived(!tokens.limit ? 'var(--color-accent)'
		: tokens.overBudget ? 'var(--color-error)'
		: tokens.trimmedMessages > 0 ? 'var(--color-warning)'
		: 'var(--color-accent)');
</script>

<svg viewBox="0 0 36 36" class="context-ring" fill="none" stroke-width="2.5" aria-hidden="true">
	<circle cx="18" cy="18" r="16" stroke="var(--color-border-raised)" />
	{#if filled > 0}
		<circle cx="18" cy="18" r="16" stroke={tone} stroke-linecap="round" pathLength="100"
			stroke-dasharray="{filled} 100" transform="rotate(-90 18 18)" />
	{/if}
	{#if share !== null}
		<text x="18" y="18" text-anchor="middle" dominant-baseline="central" fill="var(--color-text-secondary)"
			font-family="var(--font-ui)" font-size="10" font-weight="600">{Math.round(share)}%</text>
	{/if}
</svg>
