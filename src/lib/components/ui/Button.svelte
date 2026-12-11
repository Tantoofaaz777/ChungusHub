<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';

	interface Props extends HTMLButtonAttributes {
		variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
		size?: 'sm' | 'md' | 'lg';
		children: Snippet;
	}

	let {
		variant = 'primary',
		size = 'md',
		class: className = '',
		disabled = false,
		children,
		...rest
	}: Props = $props();

	const baseStyles = `
		inline-flex items-center justify-center font-ui font-semibold
		transition-all duration-150 ease-out
		focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary
		disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none disabled:translate-y-0
	`;

	// Primary, secondary and danger share one glass recipe (the hold-to-confirm Delete's):
	// a faint tint of the variant's colour, a rim of it, the colour as the text. Only the
	// tint differs. See the style block below.
	const variants = {
		primary: 'btn-glass btn-glass-accent',
		secondary: 'btn-glass btn-glass-neutral',
		ghost: 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary border border-transparent',
		danger: 'btn-glass btn-glass-danger'
	};

	const sizes = {
		sm: 'px-3 py-1.5 text-xs rounded-[var(--radius-md)] gap-1.5',
		md: 'px-4 py-2 text-sm rounded-[var(--radius-md)] gap-2',
		lg: 'px-6 py-3 text-sm rounded-[var(--radius-lg)] gap-2'
	};
</script>

<button
	type="button"
	class="{baseStyles} {variants[variant]} {sizes[size]} {className}"
	{disabled}
	{...rest}
>
	{@render children()}
</button>

<style>
	.btn-glass {
		background: color-mix(in srgb, var(--tint) 9%, transparent);
		border: 1px solid color-mix(in srgb, var(--tint) 38%, transparent);
		color: var(--tint);
	}
	.btn-glass:hover:not(:disabled) {
		background: color-mix(in srgb, var(--tint) 14%, transparent);
		border-color: color-mix(in srgb, var(--tint) 60%, transparent);
	}
	.btn-glass-accent { --tint: var(--color-accent); }
	.btn-glass-danger { --tint: var(--color-error); }
	.btn-glass-neutral { --tint: var(--color-text-primary); }
</style>
