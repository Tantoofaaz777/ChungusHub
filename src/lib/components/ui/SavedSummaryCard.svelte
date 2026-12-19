<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import { countTokens } from '#lib/tokenizer/index.ts';
	import { tokenEstimate } from '#lib/tokenizer/reactive.svelte.ts';

	let {
		title, content, kind, model, messages, sourceRange, sourceKind, status, warning = false, reason, actions
	}: {
		title: string;
		content: string;
		kind: string;
		model: string;
		messages?: number;
		sourceRange?: string;
		sourceKind?: string;
		status?: string;
		warning?: boolean;
		reason?: string;
		actions: Snippet;
	} = $props();

	let expanded = $state(false);
	const panelActive = panelActivity();
	let tokens = $state<number | null>(null);
	let counted: { content: string; model: string } | null = null;
	$effect(() => {
		if (!panelActive()) return;
		const text = content, assignedModel = model;
		if (counted?.content === text && counted.model === assignedModel) return;
		tokens = tokenEstimate(() => countTokens(text, assignedModel));
		if (tokens !== null) counted = { content: text, model: assignedModel };
	});
</script>

<article class="saved-summary-card">
	<details bind:open={expanded}>
		<summary aria-label={`Preview ${kind}: ${title}${sourceRange ? `, source ${sourceRange}` : ''}`}>
			<div class="summary-heading">
				<h4>{title}</h4>
				{#if status}<span class={['summary-status', { 'needs-review': warning }]}>{status}</span>{/if}
				<Icon name="chevronDown" class="summary-chevron w-4 h-4" />
			</div>
			<div class="summary-meta">
				{#if messages !== undefined}
					<span>
						{#if sourceKind}{sourceKind}{' · '}{/if}
						{messages} {messages === 1 ? 'message' : 'messages'}{#if sourceRange}{' · '}<span class="summary-range">{sourceRange}</span>{/if}
					</span>
				{/if}
				<span class="summary-tokens" title={`Estimated ${kind} text tokens${model ? ` · ${model}` : ''}`}>{tokens?.toLocaleString() ?? '…'} tokens</span>
			</div>
		</summary>
		{#if expanded}<div class="summary-content"><p>{content}</p></div>{/if}
	</details>
	{#if reason}<p class="summary-reason">{reason}</p>{/if}
	<div class="summary-actions">{@render actions()}</div>
</article>

<style>
	.saved-summary-card { border:1px solid var(--color-border); border-radius:var(--radius-lg); margin-bottom:.8rem; background:var(--color-bg-secondary); overflow:hidden; }
	summary { display:flex; flex-direction:column; gap:.55rem; padding:.9rem; list-style:none; cursor:pointer; }
	summary::-webkit-details-marker { display:none; }
	summary:hover { background:color-mix(in srgb, var(--color-accent) 4%, transparent); }
	summary:focus-visible { outline:2px solid var(--color-accent); outline-offset:-3px; border-radius:var(--radius-lg); }
	.summary-heading { display:flex; align-items:center; gap:.65rem; }
	h4 { flex:1; min-width:0; font-size:.95rem; font-weight:600; overflow-wrap:anywhere; }
	.summary-status { flex-shrink:0; font-size:.7rem; color:var(--color-accent); }
	.needs-review { color:var(--color-warning); }
	.summary-heading :global(.summary-chevron) { flex-shrink:0; color:var(--color-text-muted); transition:transform 140ms ease; }
	details[open] :global(.summary-chevron) { transform:rotate(180deg); }
	.summary-meta { display:flex; justify-content:space-between; flex-wrap:wrap; gap:.5rem; font-size:.72rem; color:var(--color-text-muted); }
	.summary-range { white-space:nowrap; font-variant-numeric:tabular-nums; }
	.summary-tokens { font-variant-numeric:tabular-nums; }
	.summary-content { padding:0 .9rem .9rem; }
	.summary-content p { white-space:pre-wrap; overflow-wrap:anywhere; font-size:.85rem; line-height:1.6; }
	.summary-reason { color:var(--color-text-muted); font-size:.75rem; margin:0 .9rem .7rem; }
	.summary-actions { display:flex; justify-content:flex-end; gap:.3rem; padding:.3rem .5rem; border-top:1px solid var(--color-border-subtle); }
</style>
