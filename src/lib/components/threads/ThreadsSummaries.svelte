<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';
	import Button from '#lib/components/ui/Button.svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import ExpandableTextarea from '#lib/components/ui/ExpandableTextarea.svelte';
	import RetainedView from '#lib/components/ui/RetainedView.svelte';
	import SavedSummaryCard from '#lib/components/ui/SavedSummaryCard.svelte';
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import { threadsStore as store } from '#lib/threads/store.svelte.ts';
	import { threadsConfigStore } from '#lib/threads/config.svelte.ts';
	import { threadsStoryWindow } from '#shared/threads/model.ts';
	import { MAX_THREADS_SUMMARY_LENGTH } from '#shared/threads/summary.ts';
	import type { ThreadsRound } from '#shared/threads/types.ts';

	let { visible, labels, model }: { visible: boolean; labels: ReadonlyMap<string, string>; model: string } = $props();
	const panelActive = panelActivity();
	const BATCH_SIZE = 50;
	let limit = $state(BATCH_SIZE);
	let editingId = $state<string | null>(null);
	const drafts = new SvelteMap<string, { original: string; text: string; error?: string }>();
	const rounds = $derived(store.rounds.filter((round): round is ThreadsRound & { summary: string } => !!round.summary));
	const previous = $derived(store.previousRounds);
	const onBranch = $derived(new Set(previous.map(round => round.id)));
	const included = $derived(new Set(threadsStoryWindow(previous, threadsConfigStore.value).older.map(round => round.id)));
	const selected = $derived(rounds.find(round => round.id === editingId));
	const draft = $derived(selected ? drafts.get(selected.id) : undefined);
	const text = $derived(draft?.text ?? selected?.summary ?? '');
	const trimmedText = $derived(text.trim());
	const valid = $derived(trimmedText.length > 0 && trimmedText.length <= MAX_THREADS_SUMMARY_LENGTH);
	const changed = $derived(!!draft && trimmedText !== selected?.summary);
	const conflict = $derived(changed && draft?.original !== selected?.summary);

	function edit(round: ThreadsRound, value: string) {
		if (!round.summary) return;
		const original = drafts.get(round.id)?.original ?? round.summary;
		if (value === round.summary) drafts.delete(round.id);
		else drafts.set(round.id, { original, text: value });
	}

	async function save(round: ThreadsRound) {
		const pending = drafts.get(round.id);
		const summary = pending?.text.trim();
		if (!round.summary || !pending || !summary || summary.length > MAX_THREADS_SUMMARY_LENGTH) return;
		try {
			// On a conflict, the editor exposes the latest saved text before offering an overwrite.
			await store.updateSummary(round, round.summary, summary);
			drafts.delete(round.id);
			if (editingId === round.id) editingId = null;
		} catch (error) {
			drafts.set(round.id, { ...pending, error: error instanceof Error ? error.message : String(error) });
			if (store.chatId === round.chatId) void store.syncReload();
		}
	}
</script>

<div>
	<RetainedView active={visible}>
		{#each rounds.slice(0, limit) as round (round.id)}
			<SavedSummaryCard title={labels.get(round.id) ?? 'Story summary'} kind="summary" content={round.summary} {model}
				status={included.has(round.id) ? 'In continuity' : onBranch.has(round.id) ? undefined : 'Outside current context'}>
				{#snippet actions()}
					<Button variant="ghost" size="sm" disabled={store.busy} onclick={() => editingId = round.id}>Review / edit</Button>
				{/snippet}
			</SavedSummaryCard>
		{:else}
			<EmptyState icon="threads" title="No summaries yet">Saved summaries appear here when Threads summarizes older story rounds.</EmptyState>
		{/each}
		{#if rounds.length > limit}
			<div class="summary-more">
				<Button variant="ghost" size="sm" onclick={() => limit += BATCH_SIZE}>Load more summaries</Button>
				<span>{limit.toLocaleString()} / {rounds.length.toLocaleString()}</span>
			</div>
		{/if}
	</RetainedView>
</div>

<Dialog open={visible && panelActive() && !!selected}
	title={selected ? labels.get(selected.id) ?? 'Story summary' : 'Story summary'}
	size="xl" titleAlign="left" placement="center"
	dismissible={store.phase !== 'saving-summary'}
	onClose={() => { if (store.phase !== 'saving-summary') editingId = null; }}>
	{#if selected}
		{const round = $derived(selected)}
		<div class="summary-editor">
			{#key round.id}
				<label class="sr-only" for="threads-story-summary">Story summary</label>
				<ExpandableTextarea id="threads-story-summary" value={text} onValueChange={(value) => edit(round, value)}
					dialogTitle={`Story summary · ${labels.get(round.id)}`} rows={8} macroScope="none" disabled={store.busy}
					class="input-base summary-text" />
			{/key}
			{#if conflict}
				<details class="summary-conflict">
					<summary>The saved summary changed. Review the current version.</summary>
					<p>{round.summary}</p>
				</details>
			{/if}
			{#if draft?.error}
				<p class="summary-error" role="alert">{draft.error}</p>
			{/if}
			<div class="summary-actions">
				{#if changed && !valid}
					<span class="summary-error">{trimmedText ? `Use at most ${MAX_THREADS_SUMMARY_LENGTH.toLocaleString()} characters.` : 'Enter summary text to save.'}</span>
				{:else if changed}
					<span>Unsaved changes</span>
				{/if}
				{#if draft}<Button variant="ghost" size="sm" disabled={store.busy} onclick={() => drafts.delete(round.id)}>Discard edits</Button>{/if}
				<Button size="sm" disabled={store.busy || !changed || !valid} onclick={() => save(round)}>{conflict ? 'Save my version' : 'Save summary'}</Button>
			</div>
		</div>
	{/if}
</Dialog>

<style>
	.summary-more { display:flex; align-items:center; justify-content:center; gap:.5rem; font-size:.75rem; color:var(--color-text-muted); }
	.summary-editor { display:grid; gap:.75rem; min-width:0; font-family:var(--font-ui); }
	.summary-actions { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:.5rem; }
	.summary-actions span { font-size:.72rem; color:var(--color-text-muted); }
	.summary-actions span { margin-right:auto; }
	.summary-editor :global(.summary-text) { width:100%; padding:.65rem; font-size:.8rem; line-height:1.6; }
	.summary-editor .summary-error { font-size:.75rem; color:var(--color-error); overflow-wrap:anywhere; }
	.summary-conflict { font-size:.75rem; color:var(--color-text-secondary); }
	.summary-conflict summary { cursor:pointer; }
	.summary-conflict p { margin-top:.5rem; padding:.65rem; border:1px solid var(--color-border-subtle); border-radius:var(--radius-md); white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
