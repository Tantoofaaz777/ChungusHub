<script lang="ts">
	/**
	 * The open chat's side prompts: run one over a range or write its answer by hand, review it
	 * before it is saved, and read or rewrite what is saved. Reached by the chat menu, and by `/sideprompt` while an answer waits.
	 */
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import ExpandableTextarea from '#lib/components/ui/ExpandableTextarea.svelte';
	import { sidePromptStore } from '#lib/stores/sidePrompts.svelte.ts';
	import { sidePromptResultsStore } from '#lib/stores/sidePromptResults.svelte.ts';
	import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { activeSideResults, type SidePromptResult } from '#shared/side-prompts.ts';

	const path = $derived(chatStore.currentChatState?.activePath ?? []);
	const saved = $derived(
		sidePromptResultsStore.chatId === chatStore.activeChatId
			? activeSideResults(sidePromptResultsStore.results, path)
			: new Map<string, SidePromptResult>()
	);
	// An answer belongs to the chat it was asked in; elsewhere the list shows as usual.
	// A run still in flight, or one that failed, is the composer strip's to show.
	const draft = $derived(sidePromptStore.draft?.chatId === chatStore.activeChatId && sidePromptStore.draft?.phase === 'ready' ? sidePromptStore.draft : null);
	const draftName = $derived(featurePromptsStore.sidePrompts.find((entry) => entry.id === draft?.promptId)?.name ?? 'Side prompt');

	let from = $state<number | null>(null);
	let to = $state<number | null>(null);
	/** Unsaved rewrites of saved answers, by result id. */
	let edits = $state<Record<string, string>>({});
	let busyId = $state<string | null>(null);
	let openIds = $state<string[]>([]);
	function toggle(id: string) {
		openIds = openIds.includes(id) ? openIds.filter((other) => other !== id) : [...openIds, id];
	}

	function openLibrary() {
		sidePromptStore.close();
		uiStore.gotoSettingsPage('engines');
		uiStore.settingsEngineId = 'side-prompts';
		uiStore.openSettings();
	}

	async function saveEdit(result: SidePromptResult) {
		const content = edits[result.id];
		if (content === undefined || !content.trim()) return;
		busyId = result.id;
		try {
			await sidePromptResultsStore.save({ id: result.id, chatId: result.chatId, content: content.trim() });
			delete edits[result.id];
		} catch (error) { toastStore.failed('save the side prompt answer', error); }
		finally { busyId = null; }
	}

	async function remove(result: SidePromptResult) {
		busyId = result.id;
		try {
			await sidePromptResultsStore.remove(result.chatId, result.id);
			delete edits[result.id];
		} catch (error) { toastStore.failed('delete the side prompt answer', error); }
		finally { busyId = null; }
	}
</script>

<Dialog open={sidePromptStore.open} onClose={() => sidePromptStore.close()} title="Side prompts" size="xl">
	<div class="side">
		{#if draft}
			<p><strong>{draftName}</strong> · messages {draft.from}-{draft.to}</p>
			<ExpandableTextarea value={draft.content} onValueChange={(value) => { draft.content = value; }}
				dialogTitle={draftName} macroScope="none" rows={12} disabled={sidePromptStore.saving}
				class="input-base px-3 py-2 text-text-primary side-content" />
			<div class="actions">
				<Button variant="ghost" size="sm" onclick={() => sidePromptStore.discard()} disabled={sidePromptStore.saving}>Discard</Button>
				{#if draft.written === undefined}
					<Button variant="secondary" size="sm" onclick={() => sidePromptStore.regenerate()} disabled={sidePromptStore.saving}>
						<Icon name="refresh" class="w-4 h-4" />Regenerate
					</Button>
				{/if}
				<Button size="sm" onclick={() => sidePromptStore.save()} disabled={sidePromptStore.saving || !draft.content.trim()}>
					{sidePromptStore.saving ? 'Saving…' : 'Save'}
				</Button>
			</div>
		{:else if !featurePromptsStore.sidePrompts.length}
			<p>You have no side prompts yet. Create one, then put its macro in your preset.</p>
			<div class="actions"><Button size="sm" onclick={openLibrary}>Create a side prompt</Button></div>
		{:else}
			<div class="range">
				<label>From message<input class="input-base px-2 py-1" type="number" min="1" max={path.length || 1} placeholder="1" bind:value={from} /></label>
				<label>To<input class="input-base px-2 py-1" type="number" min="1" max={path.length || 1} placeholder={String(path.length)} bind:value={to} /></label>
				<span>This chat has {path.length} {path.length === 1 ? 'message' : 'messages'}.</span>
			</div>
			<ul>
				{#each featurePromptsStore.sidePrompts as prompt (prompt.id)}
					{const result = $derived(saved.get(prompt.id))}
					<li>
						<div class="row">
							<div class="name">
								<strong>{prompt.name}</strong>
								<span>{result ? `Saved from messages ${result.fromTurn}-${result.toTurn}` : 'Nothing saved on this branch'}</span>
							</div>
							<Button variant="ghost" size="sm" class="row-action" disabled={!path.length} aria-label="Write {prompt.name} by hand" title="Write by hand"
								onclick={() => sidePromptStore.write(prompt.id, from ?? undefined, to ?? undefined)}><Icon name="pencil" class="w-4 h-4" /></Button>
							<Button variant="secondary" size="sm" class="row-action" disabled={!featurePromptsStore.sidePromptsEnabled || !path.length} aria-label="Run {prompt.name}" title="Run"
								onclick={() => sidePromptStore.run(prompt.id, from ?? undefined, to ?? undefined)}><Icon name="play" class="w-4 h-4" /></Button>
						</div>
						{#if result}
							{const text = $derived(edits[result.id] ?? result.content)}
							{const open = $derived(openIds.includes(result.id))}
							<button type="button" class={['saved-toggle', { 'is-open': open }]} aria-expanded={open} onclick={() => toggle(result.id)}>
								<span class="saved-chevron"><Icon name="chevronRight" class="w-4 h-4" /></span>
								Saved answer
							</button>
							{#if open}
								<div class="saved">
									<ExpandableTextarea value={text} onValueChange={(value) => { edits[result.id] = value; }}
										dialogTitle={prompt.name} macroScope="none" rows={8} disabled={busyId === result.id}
										class="input-base px-3 py-2 text-text-primary side-content" />
									<div class="actions">
										<Button variant="ghost" size="sm" onclick={() => remove(result)} disabled={busyId === result.id}>Delete</Button>
										<Button size="sm" onclick={() => saveEdit(result)} disabled={busyId === result.id || text === result.content || !text.trim()}>Save changes</Button>
									</div>
								</div>
							{/if}
						{/if}
					</li>
				{/each}
			</ul>
			{#if !featurePromptsStore.sidePromptsEnabled}<p>Side Prompts is switched off in Settings → Engines. Saved answers stay in the prompt.</p>{/if}
			<div class="actions"><Button variant="ghost" size="sm" onclick={openLibrary}>Edit side prompts</Button></div>
		{/if}
	</div>
</Dialog>

<style>
	.side { font-family: var(--font-ui); display: flex; flex-direction: column; gap: 0.8rem; }
	p { color: var(--color-text-muted); font-size: 0.8rem; margin: 0; }
	p strong { color: var(--color-text-primary); }
	.actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 0.4rem; }
	.range { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; font-size: 0.78rem; color: var(--color-text-secondary); }
	.range label { display: flex; align-items: center; gap: 0.4rem; }
	.range input { width: 5.5rem; }
	.range span { color: var(--color-text-muted); }
	ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
	li { display: flex; flex-direction: column; gap: 0.45rem; padding: 0.65rem 0.75rem; border: 1px solid var(--color-border-subtle); border-radius: var(--radius-md); background: var(--color-bg-tertiary); }
	.row { display: flex; align-items: center; gap: 0.75rem; }
	.row :global(.row-action) { width: 2.1rem; height: 2.1rem; flex-shrink: 0; padding: 0; }
	@media (pointer: coarse) { .row :global(.row-action) { width: 2.3rem; height: 2.3rem; } }
	.name { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; }
	.name strong { font-size: 0.85rem; color: var(--color-text-primary); }
	.name span { font-size: 0.72rem; color: var(--color-text-muted); }
	.saved-toggle {
		display: flex; align-items: center; gap: 0.35rem; width: 100%; padding: 0.45rem 0 0; border: 0;
		border-top: 1px solid var(--color-border-subtle); background: transparent; cursor: pointer;
		font-family: var(--font-ui); font-size: 0.76rem; color: var(--color-text-secondary); text-align: left;
	}
	.saved-toggle:hover, .saved-toggle.is-open { color: var(--color-text-primary); }
	.saved-chevron { display: inline-flex; color: var(--color-text-muted); transition: transform 160ms ease; }
	.is-open .saved-chevron { transform: rotate(90deg); }
	:global(.dialog-panel) li { border-color: var(--option-card-border); background: var(--option-card-bg); }
	.saved { display: flex; flex-direction: column; gap: 0.45rem; }
	@media (pointer: coarse) { .saved-toggle { min-height: 2.3rem; } }
	.side :global(.side-content) { width: 100%; margin-top: 0.3rem; max-height: 45dvh; overflow-y: auto !important; line-height: 1.5; outline: none; }
</style>
