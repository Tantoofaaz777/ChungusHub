<script lang="ts">
	/**
	 * A side prompt in flight: the same strip above the composer that Spellcheck and
	 * Impersonate use, so the story stays readable and usable while the model works. The
	 * finished answer is reviewed in `SidePromptDialog`; a failure stays here to be retried.
	 */
	import Button from '#lib/components/ui/Button.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import GenerationProgress from '#lib/components/ui/GenerationProgress.svelte';
	import { sidePromptStore } from '#lib/stores/sidePrompts.svelte.ts';
	import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
	import { engineById } from '#lib/engines/registry.ts';
	import { liveTokenCount } from '#lib/utils/live-token-count.svelte.ts';

	const engine = engineById('side-prompts');
	const draft = $derived(sidePromptStore.draft);
	const name = $derived(featurePromptsStore.sidePrompts.find((entry) => entry.id === draft?.promptId)?.name ?? engine.name);

	const reasoning = liveTokenCount({
		text: () => draft?.reasoning ?? '',
		enabled: () => draft?.phase === 'generating' && !!draft.reasoning,
		streaming: () => true, identity: () => draft?.id, model: () => draft?.model
	});
	const response = liveTokenCount({
		text: () => draft?.response ?? '',
		enabled: () => draft?.phase === 'generating' && !!draft.response,
		streaming: () => true, identity: () => draft?.id, model: () => draft?.model
	});

	// Escape closes the strip and is marked consumed, as on the transform strip
	// (shell Esc contract, architecture/ui-shell-settings.md).
	$effect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented) return;
			event.preventDefault();
			sidePromptStore.discard();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});
</script>

{#if draft}
	<section class="side-panel surface-float" aria-label={engine.name}>
		<div class="head">
			<Icon name={engine.icon} class="w-3.5 h-3.5 shrink-0 text-text-muted" />
			<span class="title font-ui">{name}</span>
			<span class="note font-ui">messages {draft.from}-{draft.to}</span>
			<button type="button" class="close" aria-label="Stop and close" title="Stop and close (Esc)" onclick={() => sidePromptStore.discard()}>
				<Icon name="close" class="w-4 h-4" />
			</button>
		</div>
		<div class={['body font-ui', { 'body--error': draft.phase === 'error' }]} aria-live="polite">
			{#if draft.phase === 'error'}
				<Icon name="warning" class="w-4 h-4 shrink-0" />
				<span>{draft.error}</span>
			{:else}
				<GenerationProgress label={`Running ${name}…`} progress={{
					reasoning: draft.reasoning ? reasoning.value : null,
					response: draft.response ? response.value : null
				}} />
			{/if}
		</div>
		<div class="foot">
			{#if draft.phase === 'error'}
				<Button variant="primary" size="sm" onclick={() => sidePromptStore.regenerate()}>Try again</Button>
			{:else}
				<Button variant="secondary" size="sm" onclick={() => sidePromptStore.discard()}>Stop</Button>
			{/if}
		</div>
	</section>
{/if}

<style>
	.side-panel {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-bottom: 0.5rem;
		padding: 0.5rem 0.55rem 0.55rem;
		border-radius: var(--radius-xl);
		box-shadow: var(--shadow-md);
	}
	.head { display: flex; align-items: center; gap: 0.4rem; }
	.title { font-size: 0.76rem; font-weight: 640; color: var(--color-text-primary); overflow-wrap: anywhere; }
	.note { margin-left: auto; font-size: 0.7rem; color: var(--color-text-muted); white-space: nowrap; }
	.close {
		display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
		width: 1.75rem; height: 1.75rem; padding: 0; border: 0; border-radius: var(--radius-md);
		background: transparent; color: var(--color-text-muted); cursor: pointer;
	}
	.close:hover { background: color-mix(in srgb, var(--color-bg-tertiary) 86%, transparent); color: var(--color-text-primary); }
	.body {
		display: flex; align-items: center; gap: 0.5rem; padding: 0.6rem 0.7rem;
		border: 1px solid var(--color-border-subtle); border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-bg-tertiary) 45%, transparent);
		font-size: 0.8rem; line-height: 1.45; color: var(--color-text-secondary); overflow-wrap: anywhere;
	}
	.body--error {
		border-color: color-mix(in srgb, var(--color-error) 30%, transparent);
		background: color-mix(in srgb, var(--color-error) 10%, transparent);
		color: var(--color-error);
	}
	.foot { display: flex; justify-content: flex-end; }
	@media (pointer: coarse) { .close { width: 2.3rem; height: 2.3rem; } }
</style>
