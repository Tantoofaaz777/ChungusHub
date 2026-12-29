<script lang="ts">
	/** How full the context window is, as a ring. The draft being typed counts too. */
	import { promptTokensStore as tokens } from '#lib/stores/promptTokens.svelte.ts';

	/** The larger form, with the share written inside (the touch composer's). */
	let { labelled = false }: { labelled?: boolean } = $props();

	let used = $derived(tokens.total + (tokens.input ?? 0));
	// No connection means no known limit: the track alone, and no alarm.
	let share = $derived(tokens.limit && !tokens.loading ? (used / tokens.limit) * 100 : null);
	let filled = $derived(Math.min(100, share ?? 0));
	let tone = $derived(!tokens.limit ? 'var(--color-accent)'
		: tokens.overBudget ? 'var(--color-error)'
		: tokens.trimmedMessages > 0 ? 'var(--color-warning)'
		: 'var(--color-accent)');
</script>

<!-- Both forms are one drawing: only the box, the radius and the line's weight differ. -->
{const box = $derived(labelled ? { size: 36, r: 16, line: 2.5 } : { size: 24, r: 9, line: 3 })}
{const mid = $derived(box.size / 2)}
<svg viewBox="0 0 {box.size} {box.size}" class={labelled ? 'context-ring--labelled' : 'w-4 h-4'} fill="none" stroke-width={box.line} aria-hidden="true">
	<circle cx={mid} cy={mid} r={box.r} stroke="var(--color-border-raised)" />
	{#if filled > 0}
		<circle cx={mid} cy={mid} r={box.r} stroke={tone} stroke-linecap="round" pathLength="100"
			stroke-dasharray="{filled} 100" transform="rotate(-90 {mid} {mid})" />
	{/if}
	{#if labelled && share !== null}
		<text x={mid} y={mid} text-anchor="middle" dominant-baseline="central" fill="var(--color-text-secondary)"
			font-family="var(--font-ui)" font-size="10" font-weight="600">{Math.round(share)}%</text>
	{/if}
</svg>
