<script lang="ts" generics="Choice extends string">
	interface Props {
		options: readonly { value: Choice; label: string }[];
		current: Choice;
		label: string;
		compact?: boolean;
	}

	let { options, current = $bindable(), label, compact = false }: Props = $props();
	const name = $props.id();
	// One capsule sliding under the segments, so a change of choice reads as it travelling.
	let chosen = $derived(Math.max(options.findIndex((option) => option.value === current), 0));
</script>

<fieldset class={['segments', { 'compact': compact }]} aria-label={label} style:--n={options.length} style:--i={chosen}>
	<span class="segments-indicator" aria-hidden="true"></span>
	{#each options as option (option.value)}
		<label>
			<input class="sr-only" type="radio" {name} value={option.value} bind:group={current} />
			<span>{option.label}</span>
		</label>
	{/each}
</fieldset>

<style>
	.segments {
		position: relative;
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		gap: 2px;
		min-inline-size: 0;
		max-inline-size: 100%;
		padding: 2px;
		border: 1px solid var(--color-border-subtle);
		/* A pill holding pills, like the Library's shelf switcher. */
		border-radius: var(--radius-full);
		background: var(--color-bg-tertiary);
	}
	/* One segment wide between the 2px insets, stepping a segment plus the 2px gap. */
	.segments-indicator {
		position: absolute;
		top: 2px;
		bottom: 2px;
		left: 2px;
		width: calc((100% - 4px - (var(--n) - 1) * 2px) / var(--n));
		border-radius: var(--radius-full);
		background: color-mix(in srgb, var(--color-accent) 9%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 38%, transparent);
		transform: translateX(calc(var(--i) * (100% + 2px)));
		transition: transform 300ms cubic-bezier(0.2, 0, 0, 1);
		pointer-events: none;
	}

	.segments label span {
		position: relative;
		display: grid;
		place-items: center;
		min-height: 1.75rem;
		padding-inline: 0.6rem;
		border-radius: var(--radius-full);
		color: var(--color-text-muted);
		font: 600 0.74rem/1.1 var(--font-ui);
		transition: color 200ms ease;
		white-space: nowrap;
		cursor: pointer;
	}
	.compact label span { padding-inline: 0; font-size: 0.66rem; }
	.segments label:hover span { color: var(--color-text-primary); }
	/* The chosen segment wears the glass of the accent buttons (New chat): accent ink over
	   the sliding capsule's tint and rim. The same on the Library tabs and the navigation bar. */
	.segments label input:checked + span {
		color: var(--color-accent);
	}
	.segments input:focus-visible + span {
		outline: 2px solid var(--color-accent);
		outline-offset: -2px;
	}
</style>
