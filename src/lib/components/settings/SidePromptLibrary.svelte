<script lang="ts">
	/**
	 * The side prompt library: name, prompt text and the macro each one answers through, as
 * rows that open to edit and drag by their lead grip to reorder, like Prompt Builder items.
	 * Edits save themselves on a short debounce and flush on hide or unmount, like every
	 * other prompt field in Settings. A name that cannot be used stays in the box, with the
	 * reason, and the stored one stands.
	 */
	import { onDestroy, untrack } from 'svelte';
	import { dragHandle, TRIGGERS, type DndEvent } from 'svelte-dnd-action';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import ExpandableTextarea from '#lib/components/ui/ExpandableTextarea.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { copyText } from '#lib/utils/clipboard.ts';
	import { sidePromptKey, sidePromptNameError, type SidePrompt } from '#shared/side-prompts.ts';
	import { fromAction } from 'svelte/attachments';
	import { dragZone } from '#lib/actions/dragZone.ts';

	const panelActive = panelActivity();

	let drafts = $state<Record<string, { name: string; prompt: string }>>({});
	let removing = $state<SidePrompt | null>(null);
	let copied = $state<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | null = null;
	let openIds = $state<string[]>([]);
	// The rows as drawn. The drag library moves them here; the store takes the order on drop.
	let list = $state<SidePrompt[]>([]);
	let dragging = $state(false);
	$effect(() => { if (!dragging) list = [...featurePromptsStore.sidePrompts]; });

	const flipDurationMs = 200;
	const isOpen = (id: string) => openIds.includes(id);
	function toggle(id: string) {
		openIds = isOpen(id) ? openIds.filter((other) => other !== id) : [...openIds, id];
	}
	function onToggleKey(event: KeyboardEvent, id: string) {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		toggle(id);
	}
	function stripBodyFromDragPreview(el?: HTMLElement) {
		el?.querySelector('[data-item-body]')?.remove();
	}
	function consider(event: CustomEvent<DndEvent<SidePrompt>>) {
		// Only the dragged row closes, so the gap it leaves stays small.
		openIds = openIds.filter((id) => id !== event.detail.info.id);
		dragging = event.detail.info.trigger !== TRIGGERS.DRAG_STOPPED;
		list = event.detail.items;
	}
	function finalize(event: CustomEvent<DndEvent<SidePrompt>>) {
		list = event.detail.items;
		featurePromptsStore.reorderSidePrompts(list.map((entry) => entry.id));
		dragging = false;
	}

	const nameOf = (entry: SidePrompt) => drafts[entry.id]?.name ?? entry.name;
	const textOf = (entry: SidePrompt) => drafts[entry.id]?.prompt ?? entry.prompt;
	const nameError = (entry: SidePrompt) =>
		sidePromptNameError(nameOf(entry), featurePromptsStore.sidePrompts.filter((other) => other.id !== entry.id));

	function edit(entry: SidePrompt, patch: Partial<{ name: string; prompt: string }>) {
		drafts[entry.id] = { name: nameOf(entry), prompt: textOf(entry), ...patch };
		if (timer) clearTimeout(timer);
		timer = setTimeout(commit, 600);
	}

	function commit() {
		if (timer) clearTimeout(timer);
		timer = null;
		for (const entry of featurePromptsStore.sidePrompts) {
			const draft = drafts[entry.id];
			if (!draft) continue;
			const name = nameError(entry) ? entry.name : draft.name.trim();
			if (name !== entry.name || draft.prompt !== entry.prompt) {
				featurePromptsStore.saveSidePrompt({ id: entry.id, name, prompt: draft.prompt });
			}
		}
	}

	$effect(() => { if (!panelActive()) untrack(commit); });
	onDestroy(commit);

	function create() {
		commit();
		const taken = new Set(featurePromptsStore.sidePrompts.map((entry) => sidePromptKey(entry.name)));
		let name = 'prompt';
		for (let n = 2; taken.has(name); n++) name = `prompt-${n}`;
		const id = crypto.randomUUID();
		featurePromptsStore.saveSidePrompt({ id, name, prompt: '' });
		openIds = [...openIds, id];
	}

	function remove(entry: SidePrompt) {
		delete drafts[entry.id];
		featurePromptsStore.deleteSidePrompt(entry.id);
		removing = null;
	}

	async function copyMacro(entry: SidePrompt) {
		try { await copyText(`{{side::${entry.name}}}`); }
		catch { toastStore.error('Copy failed. Type the macro out instead.'); return; }
		copied = entry.id;
		setTimeout(() => { if (copied === entry.id) copied = null; }, 1300);
	}
</script>

<section class="card">
	<div class="card-head">
		<span class="card-title">Library</span>
		<button type="button" class="link-btn add" onclick={create}>New side prompt</button>
	</div>
	<div class="card-body">
		{#if !featurePromptsStore.sidePrompts.length}
			<p class="note">No side prompts yet.</p>
		{/if}
		{#if list.length}
			<div class="list" {@attach dragZone(() => ({ items: list, type: 'side-prompts', flipDurationMs, dropTargetStyle: {}, delayTouchStart: 180, transformDraggedElement: stripBodyFromDragPreview }))}
				onconsider={consider} onfinalize={finalize}>
				{#each list as entry (entry.id)}
					{const open = $derived(isOpen(entry.id))}
					{const problem = $derived(nameError(entry))}
					<div class={['row', { 'is-open': open }]}>
						<div class="head">
							<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
							<span class="lead" {@attach fromAction(dragHandle)} aria-label="Drag to reorder {entry.name}" title="Drag to reorder" onclick={() => toggle(entry.id)}>
								<span class="lead-chevron"><Icon name="chevronRight" class="w-4 h-4" /></span>
								<span class="lead-grip"><Icon name="menu" class="w-4 h-4" strokeWidth={1.5} /></span>
							</span>
							<div class="main" role="button" tabindex="0" aria-expanded={open} title="Click to edit"
								onclick={() => toggle(entry.id)} onkeydown={(e) => onToggleKey(e, entry.id)}>
								<span class="row-name">{entry.name}</span>
								{#if problem}<span class="warn" title={problem}><Icon name="warning" class="w-4 h-4" strokeWidth={1.5} /></span>{/if}
							</div>
							<button type="button" class="macro" title="Click to copy" onclick={() => copyMacro(entry)}>
								{copied === entry.id ? 'copied' : `{{side::${entry.name}}}`}
							</button>
							<button type="button" class="del" title="Delete side prompt" aria-label={`Delete ${entry.name}`} onclick={() => (removing = entry)}>
								<Icon name="trash" class="w-4 h-4" strokeWidth={1.5} />
							</button>
						</div>
						{#if open}
							<div data-item-body class="body">
								<input class="input-base name" aria-label="Side prompt name" spellcheck="false" maxlength="40"
									value={nameOf(entry)} oninput={(e) => edit(entry, { name: e.currentTarget.value })} />
								{#if problem}<p class="problem" role="alert">{problem}</p>{/if}
								<ExpandableTextarea value={textOf(entry)} onValueChange={(value) => edit(entry, { prompt: value })}
									dialogTitle={`Side prompt · ${entry.name}`} expandLabel={`Expand ${entry.name} prompt`}
									macroScope="standalone" spellcheck={false} rows={6} class="input-base px-3 py-2 side-template"
									expandedClass="font-mono text-sm text-text-primary" />
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
		<p class="note">Run one in a chat with <code>/sideprompt name 1-60</code>. <code>{'{{previous}}'}</code> in the text is replaced by the answer already saved, so a prompt can update it.</p>
	</div>
</section>

<ConfirmDialog open={removing !== null} title="Delete side prompt?"
	message={`"${removing?.name ?? ''}" will be removed from the library. Its macro will print nothing and its saved answers will no longer be used.`}
	confirmLabel="Delete" variant="danger" destructive onConfirm={() => { if (removing) remove(removing); }} onCancel={() => (removing = null)} />

<style>
	.add { margin-left: auto; font-size: 0.72rem; }
	.list {
		margin-bottom: 0.7rem; overflow: hidden; border: 1px solid var(--color-border-subtle); border-radius: var(--radius-lg);
		background: color-mix(in srgb, var(--color-bg-secondary) 84%, transparent);
	}
	.row { border-bottom: 1px solid var(--color-border-subtle); }
	.row:last-child { border-bottom: 0; }
	.row.is-open {
		background: color-mix(in srgb, var(--color-bg-secondary) 60%, transparent);
		box-shadow: inset 2px 0 0 color-mix(in srgb, var(--color-accent) 55%, transparent);
	}
	.head { display: flex; align-items: center; gap: 0.5rem; padding: 0 0.6rem; transition: background-color 120ms ease; }
	.head:hover { background: color-mix(in srgb, var(--color-bg-tertiary) 50%, transparent); }
	.lead { position: relative; align-self: stretch; width: 1.15rem; min-height: 2.2rem; flex-shrink: 0; color: var(--color-text-muted); }
	.lead-chevron, .lead-grip {
		position: absolute; inset: 0; display: inline-flex; align-items: center; justify-content: center;
		transition: opacity 120ms ease, transform 160ms ease;
	}
	.lead-grip { opacity: 0; }
	.row.is-open .lead-chevron { transform: rotate(90deg); }
	.main {
		flex: 1; align-self: stretch; display: flex; align-items: center; gap: 0.4rem; min-width: 0;
		padding: 0.45rem 0; user-select: none; cursor: pointer;
	}
	.row-name {
		overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
		font-family: var(--font-ui); font-size: 0.8rem; color: var(--color-text-primary);
	}
	.warn { display: inline-flex; flex-shrink: 0; color: var(--color-warning); }
	.macro {
		max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
		padding: 0.1rem 0.4rem; border-radius: var(--radius-sm); border: 1px solid var(--color-border-subtle);
		font-family: var(--font-mono, monospace); font-size: 0.68rem; color: var(--color-accent); cursor: pointer;
	}
	.del {
		display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 1.6rem; height: 1.6rem;
		padding: 0; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--color-text-muted); cursor: pointer;
	}
	.del:hover { color: var(--color-error); background: color-mix(in srgb, var(--color-error) 12%, transparent); }
	@media (hover: hover) {
		.row:not(.is-open) .head:hover .lead-chevron { opacity: 0; }
		.row:not(.is-open) .head:hover .lead-grip { opacity: 1; }
	}
	@media (hover: none) {
		.lead-chevron { opacity: 0; }
		.lead-grip { opacity: 1; }
	}
	.body { display: flex; flex-direction: column; gap: 0.35rem; padding: 0.2rem 0.6rem 0.7rem; }
	.name { width: 100%; padding: 0.35rem 0.6rem; font-size: 0.8rem; color: var(--color-text-primary); }
	.problem { margin: 0; font-family: var(--font-ui); font-size: 0.72rem; color: var(--color-warning); }
	.note { margin: 0; font-family: var(--font-ui); font-size: 0.72rem; line-height: 1.45; color: var(--color-text-muted); }
	.body :global(.side-template) {
		width: 100%; resize: vertical; color: var(--color-text-primary);
		font-family: var(--font-mono, monospace); font-size: 0.76rem; line-height: 1.5;
	}
</style>
