<script lang="ts">
	import { chatStore } from '#lib/stores/chat.svelte.ts';

	// Reads the visible stream, so a retry running in a chat the reader has left stays out of this one.
	const retry = $derived(chatStore.visibleStreamPreview?.retry ?? null);

	let now = $state(Date.now());
	$effect(() => {
		if (!retry) return;
		const until = retry.until;
		now = Date.now();
		if (now >= until) return;
		const timer = setInterval(() => {
			now = Date.now();
			if (now >= until) clearInterval(timer);
		}, 250);
		return () => clearInterval(timer);
	});

	const secondsLeft = $derived(retry ? Math.max(0, Math.ceil((retry.until - now) / 1000)) : 0);
</script>

{#if retry}
	<div class="retry-notice" role="status">
		<span class="retry-what">{retry.service} is unavailable ({retry.status}).</span>
		<span class="retry-when">
			{secondsLeft > 0 ? `Retrying in ${secondsLeft}s` : 'Retrying…'}
			· attempt {retry.attempt} of {retry.max}
		</span>
	</div>
{/if}

<style>
	.retry-notice {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.1rem 0.5rem;
		margin: 0.4rem 0.7rem;
		padding: 0.4rem 0.6rem;
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
	}

	.retry-when {
		color: var(--color-text-muted);
		font-variant-numeric: tabular-nums;
	}
</style>
