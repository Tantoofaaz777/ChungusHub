<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import InfoTip from '#lib/components/ui/InfoTip.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import { holdMsForBlast } from '#lib/components/ui/HoldToConfirmButton.svelte';
	import RegexRuleEditor from '#lib/components/regex/RegexRuleEditor.svelte';
	import RegexRoutingIcons from '#lib/components/regex/RegexRoutingIcons.svelte';
	import { dragHandle, TRIGGERS, type DndEvent } from 'svelte-dnd-action';
	import { regexRulesStore } from '#lib/stores/regex-rules.svelte.ts';
	import { presetService } from '#lib/services/presets.svelte.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import {
		isRuleInert,
		regexRuleError,
		routingSentence,
		serializeRegexRules,
		type RegexRule
	} from '#lib/utils/regex-rules.ts';
	import {
		flattenRegexLayout,
		parseRegexImport,
		rulesInFolders,
		serializeRegexExport,
		type RegexEntry,
		type RegexFolder
	} from '#lib/utils/regex-folders.ts';
	import { regexSample } from '#lib/stores/regexSample.svelte.ts';
	import { fromAction } from 'svelte/attachments';
	import { dragZone } from '#lib/actions/dragZone.ts';

	const flipDurationMs = 160;

	/** What both zones drag. One shape for the two, because the library marks the item it is
	 *  carrying on the object itself, and rebuilding it between zones loses that mark. */
	type RuleRow = { id: string; kind: 'rule'; rule: RegexRule };
	type Row = RuleRow | { id: string; kind: 'folder'; folder: RegexFolder; rows: RuleRow[] };

	const ruleRow = (rule: RegexRule): RuleRow => ({ id: rule.id, kind: 'rule', rule });
	const toRows = (entries: RegexEntry[]): Row[] =>
		entries.map((e) => (e.kind === 'rule' ? e : { id: e.id, kind: 'folder', folder: e.folder, rows: e.rules.map(ruleRow) }));

	// Local copy the drag zones reorder; synced with the store between drags.
	// Seeded synchronously (the store loads during boot) so the empty state
	// never flashes before the first $effect run.
	let list = $state<Row[]>(toRows(regexRulesStore.layout()));
	$effect(() => {
		list = toRows(regexRulesStore.layout());
	});

	let total = $derived(regexRulesStore.rules.length);
	let folders = $derived(regexRulesStore.folders);
	let activeCount = $derived(rulesInFolders(regexRulesStore.rules, folders).filter((r) => r.enabled).length);

	// Folders only go on the top level, so their own zones refuse one being dragged.
	let draggingFolder = $state(false);
	let renamingId = $state<string | null>(null);

	// The active preset's own rules, listed but never edited (see the markup's note). The
	// count reads switches, exactly like the own list's above it; a rule that is on but
	// broken or inert says so on its own row rather than being quietly subtracted here.
	let carried = $derived(regexRulesStore.carriedFrom(presetService.getActiveEffectivePreset()));
	let carriedFrom = $derived(presetService.getActiveEffectivePreset()?.name ?? 'the active preset');
	let cardCharacter = $derived(
		characterLibraryStore.entries.find((e) => e.id === chatStore.activeChat?.characterId && e.type === 'character')
	);
	let cardRules = $derived(cardCharacter?.identity.regexRules ?? []);
	let cardFrom = $derived(cardCharacter?.identity.name || 'this character');

	// One rule's editor open at a time, so the tab reads as a list, not a wall of forms. The
	// two groups keep their own, so opening a preset's rule to read it doesn't close the
	// one you were writing.
	let expandedId = $state<string | null>(null);
	let expandedCarriedId = $state<string | null>(null);
	let fileInput = $state<HTMLInputElement | undefined>(undefined);
	let confirmRestore = $state(false);

	// The live tester's sample, shared across rules so a phrase you're tuning
	// against survives switching between them, and across visits (regexSample). Seeded
	// so every shipped default rule has something to light up out of the box.

	// The story's own last reply, offered to the tester as a one-click sample: a synthetic
	// seed proves a pattern compiles, real output proves it does what was meant. Undefined
	// with no chat open, which is what hides the button rather than showing a dead one.
	let lastReply = $derived(
		[...(chatStore.currentChatState?.activePath ?? [])]
			.reverse()
			.find((m) => m.role === 'assistant' && m.content.trim())?.content
	);

	/** Take a carried rule into the reader's own list, and stand the preset's copy down so
	 *  the same rewrite cannot run twice. The copy is a new row: fresh id, and it starts at
	 *  the state the reader had it in rather than the state the author shipped. */
	function copyCarried(rule: RegexRule): void {
		const { id: _presetId, ...source } = rule;
		const copy = regexRulesStore.addRule({
			...source,
			enabled: regexRulesStore.carriedEnabled(rule),
			targets: [...rule.targets],
			scopes: [...rule.scopes]
		});
		regexRulesStore.setCarriedEnabled(rule, false);
		expandedCarriedId = null;
		expandedId = copy.id;
		toastStore.success(`Copied “${rule.name}” to your rules`);
	}

	function handleAdd(): void {
		const rule = regexRulesStore.addRule();
		expandedId = rule.id;
	}

	function handleAddFolder(): void {
		renamingId = regexRulesStore.addFolder().id;
	}

	function commitName(folder: RegexFolder, value: string): void {
		if (renamingId !== folder.id) return;
		renamingId = null;
		if (value.trim()) regexRulesStore.updateFolder(folder.id, { name: value.trim() });
	}

	function focusName(node: HTMLInputElement): void {
		node.focus();
		node.select();
	}

	function removeFolder(folder: RegexFolder): void {
		regexRulesStore.removeFolder(folder.id);
		toastStore.success(`Removed “${folder.name}”. Its rules stayed in the list.`);
	}

	function handleDuplicate(rule: RegexRule): void {
		const copy = regexRulesStore.duplicateRule(rule.id);
		if (copy) expandedId = copy.id;
	}

	// The gate: a rule is a crafted pattern, not a line to retype, so deleting one asks
	// once in a dialog naming it (the destructive-act ladder,
	// architecture/ui-shell-settings.md). Deletion is immediate and final once confirmed.
	let deleteTarget = $state<RegexRule | null>(null);

	function confirmDelete(): void {
		const rule = deleteTarget;
		deleteTarget = null;
		if (!rule) return;
		if (expandedId === rule.id) expandedId = null;
		regexRulesStore.removeRule(rule.id);
	}

	// Restoring over an existing list wipes it, so confirm first. From an empty
	// list there's nothing to lose, so the starter pack comes straight back.
	function handleRestore(): void {
		if (total === 0 && folders.length === 0) restoreDefaults();
		else confirmRestore = true;
	}

	function restoreDefaults(): void {
		confirmRestore = false;
		expandedId = null;
		regexRulesStore.restoreDefaults();
	}

	function consider(e: CustomEvent<DndEvent<Row>>): void {
		draggingFolder = folders.some((f) => f.id === e.detail.info.id);
		list = e.detail.items;
	}

	function setFolderRows(folderId: string, rows: RuleRow[]): void {
		list = list.map((r) => (r.kind === 'folder' && r.id === folderId ? { ...r, rows } : r));
	}

	/**
	 * A drop, on the top level (`folderId` null) or in a folder. A move between two zones
	 * finalizes both, and only the destination is believed: the zone the item left can still
	 * report it, so it is ignored, and the item is cleared from everywhere else.
	 */
	function drop(e: CustomEvent<DndEvent<Row>>, folderId: string | null): void {
		const { id, trigger } = e.detail.info;
		if (trigger === TRIGGERS.DROPPED_INTO_ANOTHER) return;
		if (folderId === null) list = e.detail.items;
		else setFolderRows(folderId, e.detail.items as RuleRow[]);
		list = list
			.filter((r) => folderId === null || r.id !== id)
			.map((r) => (r.kind === 'folder' && r.id !== folderId ? { ...r, rows: r.rows.filter((row) => row.id !== id) } : r));
		commitDrag();
	}

	function commitDrag(): void {
		draggingFolder = false;
		regexRulesStore.arrange(
			list.map((r): RegexEntry =>
				r.kind === 'rule' ? r : { id: r.id, kind: 'folder', folder: r.folder, rules: r.rows.map((row) => row.rule) }
			)
		);
	}

	function openImport(): void {
		fileInput?.click();
	}

	function download(json: string, filename: string): void {
		const blob = new Blob([json], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	}

	function safeFilename(name: string): string {
		return name.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'regex-rule';
	}

	function exportAll(): void {
		download(serializeRegexExport(flattenRegexLayout(regexRulesStore.layout())), 'regex-rules.json');
	}

	function exportOne(rule: RegexRule): void {
		download(serializeRegexRules([rule]), `${safeFilename(rule.name)}.json`);
	}

	async function importFile(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		try {
			if (file.size > 2 * 1024 * 1024) throw new Error('Rule files must be smaller than 2 MB.');
			const imported = parseRegexImport(await file.text());
			regexRulesStore.importRules(imported);
			const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
			const inFolders = imported.folders.length ? ` in ${count(imported.folders.length, 'folder')}` : '';
			toastStore.success(`Imported ${count(imported.rules.length, 'rule')}${inFolders}`);
		} catch (e) {
			toastStore.failed('import those rules', e);
		}
	}
</script>

<input
	bind:this={fileInput}
	type="file"
	accept=".json,application/json"
	class="hidden"
	onchange={importFile}
/>

{#snippet ruleCard(rule: RegexRule, stoodDown: boolean)}
	{const error = $derived(regexRuleError(rule))}
	{const inert = $derived(isRuleInert(rule))}
	{const expanded = $derived(expandedId === rule.id)}
	<div class={['rx-rule', { 'rx-rule-open': expanded, 'rx-rule-off': !rule.enabled || stoodDown }]}>
		<div class="rx-row">
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<span class="rx-grip" {@attach fromAction(dragHandle)} aria-label="Drag to reorder" title="Drag to reorder">
				<Icon name="menu" class="w-4 h-4" strokeWidth={1.5} />
			</span>
			<button
				type="button"
				class="rx-rule-main"
				onclick={() => (expandedId = expanded ? null : rule.id)}
				aria-expanded={expanded}
			>
				<span class="rx-rule-text">
					<span class="rx-rule-name">
						<span class="rx-name-text">{rule.name}</span>
						{#if error}
							<span class="rx-pill rx-pill-error" title={error}>
								<Icon name="warning" class="w-3 h-3" />
								invalid
							</span>
						{:else if inert}
							<span class="rx-pill rx-pill-warn" title={routingSentence(rule)}>
								inert
							</span>
						{/if}
					</span>
					{#if rule.description}
						<span class="rx-rule-desc" title={rule.description}>{rule.description}</span>
					{/if}
				</span>
				{#if !inert}
					<RegexRoutingIcons {rule} />
				{/if}
				<Icon name="chevronDown" class="w-4 h-4 rx-chevron" />
			</button>
			<Toggle
				checked={rule.enabled}
				label="Enable {rule.name}"
				onchange={(on) => regexRulesStore.updateRule(rule.id, { enabled: on })}
			/>
		</div>

		{#if expanded}
			<div class="rx-editor-shell">
				<RegexRuleEditor
					{rule}
					onPatch={(patch) => regexRulesStore.updateRule(rule.id, patch)}
					bind:sampleText={regexSample.text}
					{lastReply}
				>
					{#snippet footer()}
						<div class="rx-foot-group">
							<button type="button" class="rx-btn" onclick={() => handleDuplicate(rule)}>
								<Icon name="copy" class="w-3.5 h-3.5" />
								Duplicate
							</button>
							<button type="button" class="rx-btn" onclick={() => exportOne(rule)} title="Download this rule as JSON">
								<Icon name="download" class="w-3.5 h-3.5" />
								Export
							</button>
							{#if folders.length > 0}
								<select
									class="rx-btn rx-move"
									aria-label="Folder of {rule.name}"
									value={folders.find((f) => f.ruleIds.includes(rule.id))?.id ?? ''}
									onchange={(e) => regexRulesStore.moveRule(rule.id, e.currentTarget.value || null)}
								>
									<option value="">No folder</option>
									{#each folders as f (f.id)}
										<option value={f.id}>{f.name}</option>
									{/each}
								</select>
							{/if}
						</div>
						<button type="button" class="rx-btn rx-btn-danger" onclick={() => (deleteTarget = rule)}>
							<Icon name="trash" class="w-3.5 h-3.5" />
							Delete
						</button>
					{/snippet}
				</RegexRuleEditor>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet folderCard(folder: RegexFolder, rows: RuleRow[])}
	<div class={['rx-folder', { 'is-off': !folder.enabled }]}>
		<div class="rx-row">
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<span class="rx-grip" {@attach fromAction(dragHandle)} aria-label="Drag to reorder" title="Drag to reorder">
				<Icon name="menu" class="w-4 h-4" strokeWidth={1.5} />
			</span>
			{#if renamingId === folder.id}
				<input
					class="rx-folder-input"
					aria-label="Folder name"
					value={folder.name}
					{@attach focusName}
					onblur={(e) => commitName(folder, e.currentTarget.value)}
					onkeydown={(e) => {
						e.stopPropagation();
						if (e.key === 'Enter') commitName(folder, e.currentTarget.value);
						else if (e.key === 'Escape') renamingId = null;
					}}
				/>
			{:else}
				<button
					type="button"
					class={['rx-rule-main', 'rx-folder-main', { 'is-collapsed': folder.collapsed }]}
					onclick={() => regexRulesStore.updateFolder(folder.id, { collapsed: !folder.collapsed })}
					aria-expanded={!folder.collapsed}
				>
					<Icon name="chevronDown" class="w-4 h-4 rx-chevron" />
					<Icon name="folder" class="w-3.5 h-3.5 flex-shrink-0" />
					<span class="rx-name-text rx-folder-name">{folder.name}</span>
					<span class="rx-carried-count">
						{folder.enabled ? rows.filter((r) => r.rule.enabled).length : 0}/{rows.length} on
					</span>
				</button>
			{/if}
			<button type="button" class="rx-icon-btn" onclick={() => (renamingId = folder.id)} aria-label="Rename {folder.name}" title="Rename folder">
				<Icon name="pencil" class="w-3.5 h-3.5" />
			</button>
			<button type="button" class="rx-icon-btn" onclick={() => removeFolder(folder)} aria-label="Remove {folder.name}" title="Remove folder, keeping its rules">
				<Icon name="trash" class="w-3.5 h-3.5" />
			</button>
			<Toggle
				checked={folder.enabled}
				label="Enable folder {folder.name}"
				onchange={(on) => regexRulesStore.updateFolder(folder.id, { enabled: on })}
			/>
		</div>
		{#if !folder.collapsed}
			<div class="rx-folder-body">
				<div
					class="rx-list rx-folder-list"
					{@attach dragZone(() => ({ items: rows, type: 'regex-rules', flipDurationMs, dropTargetStyle: {}, dropFromOthersDisabled: draggingFolder }))}
					onconsider={(e) => setFolderRows(folder.id, e.detail.items)}
					onfinalize={(e) => drop(e as CustomEvent<DndEvent<Row>>, folder.id)}
				>
					{#each rows as row (row.id)}
						<div>{@render ruleCard(row.rule, !folder.enabled)}</div>
					{/each}
				</div>
				{#if rows.length === 0}
					<p class="rx-folder-hint">Drag rules here</p>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<section class="card rx-card space-y-3" data-setting="regex-rules">
	<header class="rx-header">
		<div class="rx-title">
			<span class="card-title">Regex Rules</span>
			<InfoTip
				text="Display and prompt rules never modify saved messages, so switching one off restores the original text. Response rules rewrite new replies for good. SillyTavern regex scripts import directly."
			/>
			{#if total > 0}
				<span class="rx-count" title="Enabled rules">{activeCount}/{total} on</span>
			{/if}
		</div>
		<div class="rx-tools">
			<button type="button" class="rx-btn" onclick={handleRestore} title="Replace the current rules with the shipped starter pack">
				<Icon name="refresh" class="w-3.5 h-3.5" />
				<span class="rx-btn-label">Restore defaults</span>
			</button>
			<button type="button" class="rx-btn" onclick={openImport} title="Import rules or SillyTavern regex scripts">
				<Icon name="upload" class="w-3.5 h-3.5" />
				<span class="rx-btn-label">Import</span>
			</button>
			<button type="button" class="rx-btn" onclick={exportAll} disabled={total === 0} title="Download every rule and folder as JSON">
				<Icon name="download" class="w-3.5 h-3.5" />
				<span class="rx-btn-label">Export</span>
			</button>
			<button type="button" class="rx-btn" onclick={handleAddFolder} title="Group rules in a folder">
				<Icon name="folder" class="w-3.5 h-3.5" />
				<span class="rx-btn-label">New folder</span>
			</button>
			<button type="button" class="rx-btn rx-btn-primary" onclick={handleAdd}>
				<Icon name="plus" class="w-3.5 h-3.5" />
				<span class="rx-btn-label">New rule</span>
			</button>
		</div>
	</header>

	{#if total === 0 && folders.length === 0}
		<div class="rx-empty">
			<EmptyState icon="filter" size="sm" title="No rules yet">
				Find & replace over chat text as it flows: what you read, what the model reads, or both.
				Saved messages stay untouched unless a rule rewrites the response.
				{#snippet actions()}
					<button type="button" class="rx-btn rx-btn-primary" onclick={handleAdd}>
						<Icon name="plus" class="w-3.5 h-3.5" />
						New rule
					</button>
					<button type="button" class="rx-btn" onclick={openImport}>
						<Icon name="upload" class="w-3.5 h-3.5" />
						Import
					</button>
					<button type="button" class="rx-btn" onclick={handleRestore}>
						<Icon name="refresh" class="w-3.5 h-3.5" />
						Restore defaults
					</button>
				{/snippet}
			</EmptyState>
			<p class="rx-empty-hint">SillyTavern regex scripts import as-is.</p>
		</div>
	{:else}
		<div
			class="rx-list"
			{@attach dragZone(() => ({ items: list, type: 'regex-rules', flipDurationMs, dropTargetStyle: {} }))}
			onconsider={consider}
			onfinalize={(e) => drop(e, null)}
		>
			{#each list as entry (entry.id)}
				<div>
					{#if entry.kind === 'folder'}
						{@render folderCard(entry.folder, entry.rows)}
					{:else}
						{@render ruleCard(entry.rule, false)}
					{/if}
				</div>
			{/each}
		</div>
		{#if total > 1}
			<p class="rx-order-note">
				Rules run top to bottom, and each one sees the previous one's output.
			</p>
		{/if}
	{/if}

	<!-- Rules the active preset brought with it. They run after everything above and the
	     rules themselves stay the author's: an edited copy would no longer be the preset's,
	     and the next preset update would silently disagree with it. The switch is the
	     reader's, and it is stored as a deviation from what the author shipped, so a rule
	     nobody touched keeps following the preset. -->
	{#snippet carriedGroup(group: { from: string; tip: string; noun: string; rules: RegexRule[] })}
		<div class="rx-carried">
			<div class="rx-carried-head">
				<Icon name="sliders" class="w-3.5 h-3.5 flex-shrink-0" strokeWidth={1.5} />
				<span class="rx-carried-title">From “{group.from}”</span>
				<InfoTip
					text={group.tip}
				/>
				<span class="rx-carried-count">{group.rules.filter((r) => regexRulesStore.carriedEnabled(r)).length}/{group.rules.length} on</span>
			</div>
			<div class="rx-carried-list">
				{#each group.rules as rule (rule.id)}
					{const on = $derived(regexRulesStore.carriedEnabled(rule))}
					{const error = $derived(regexRuleError(rule))}
					{const open = $derived(expandedCarriedId === rule.id)}
					<div class={['rx-carried-rule', { 'is-off': !on, 'is-open': open }]}>
						<div class="rx-carried-row">
							<button
								type="button"
								class="rx-carried-main"
								onclick={() => (expandedCarriedId = open ? null : rule.id)}
								aria-expanded={open}
							>
								<span class="rx-carried-text">
									<span class="rx-carried-name">{rule.name}</span>
									{#if rule.description}
										<span class="rx-rule-desc">{rule.description}</span>
									{/if}
								</span>
								{#if error}
									<span class="rx-pill rx-pill-error" title={error}>
										<Icon name="warning" class="w-3 h-3" />
										invalid
									</span>
								{:else if isRuleInert(rule)}
									<span class="rx-pill rx-pill-warn" title={routingSentence(rule)}>
										inert
									</span>
								{:else}
									<RegexRoutingIcons {rule} />
								{/if}
								<Icon name="chevronDown" class="w-4 h-4 rx-chevron" />
							</button>
							<Toggle
								checked={on}
								label="Enable {rule.name}"
								onchange={(next) => regexRulesStore.setCarriedEnabled(rule, next)}
							/>
						</div>

						<!-- Read, don't edit. The fields are frozen because the rule is the
						     author's, but the tester runs, which is the half that answers what a
						     stranger's find & replace actually does to your story. -->
						{#if open}
							<div class="rx-editor-shell">
								<RegexRuleEditor {rule} bind:sampleText={regexSample.text} {lastReply}>
									{#snippet footer()}
										<p class="rx-carried-note">
											This rule is the author's. A copy becomes yours to edit, and the
											{group.noun}'s own switches off so the two cannot both run.
										</p>
										<button type="button" class="rx-btn" onclick={() => copyCarried(rule)}>
											<Icon name="copy" class="w-3.5 h-3.5" />
											Copy to my rules
										</button>
									{/snippet}
								</RegexRuleEditor>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/snippet}

	{#if carried.length > 0}
		{@render carriedGroup({
			from: carriedFrom,
			noun: 'preset',
			tip: 'These belong to the active preset, not to you. They run after your own rules and leave when you switch presets. Switch one off and it stays off for you; the rule itself is the author\'s, so copy it to change it.',
			rules: carried
		})}
	{/if}

	<!-- The character the open chat is with carries rules of its own, which run after the
	     preset's. Same contract as above: read, test, switch, copy; the card's copy stays the
	     author's. Absent with no chat open or with a card that carries none. -->
	{#if cardRules.length > 0}
		{@render carriedGroup({
			from: cardFrom,
			noun: 'card',
			tip: 'These belong to the character the open chat is with, not to you. They run after your own rules and the preset\'s, and leave when you change character. Switch one off and it stays off for you; the rule itself is the card\'s, so copy it to change it.',
			rules: cardRules
		})}
	{/if}
</section>

<ConfirmDialog
	open={confirmRestore}
	title="Restore default rules"
	message={`Replace all ${total} rule${total === 1 ? '' : 's'} and remove every folder, leaving the shipped starter pack? Every one goes, including rules you created. Export first if you might want them back.`}
	confirmLabel="Restore defaults"
	variant="danger"
	destructive
	holdMs={holdMsForBlast(total)}
	onConfirm={restoreDefaults}
	onCancel={() => (confirmRestore = false)}
/>

<ConfirmDialog
	open={deleteTarget !== null}
	title="Delete rule"
	message={`Delete "${deleteTarget?.name}"? This cannot be undone. Export it first if you might want it back.`}
	confirmLabel="Delete"
	variant="danger"
	destructive
	onConfirm={confirmDelete}
	onCancel={() => (deleteTarget = null)}
/>

<style>
	/* The panel hosting this tab ranges from a ~220px dock margin to a ~1250px
	   overlay independent of the viewport, so every layout switch below queries
	   the card's own width. */
	.rx-card {
		container-type: inline-size;
	}

	/* --- Rules the active preset carries --- */

	.rx-carried {
		margin-top: 0.25rem;
		padding-top: 0.75rem;
		border-top: 1px dashed var(--color-border-subtle);
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.rx-carried-head {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
		color: var(--color-text-muted);
	}

	.rx-carried-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}

	.rx-carried-count {
		margin-left: auto;
		flex-shrink: 0;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		font-variant-numeric: tabular-nums;
	}

	.rx-carried-list {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
	}

	.rx-carried-rule {
		border-radius: var(--radius-md);
		transition: background-color 120ms ease;
	}

	.rx-carried-rule:hover:not(.is-open) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 45%, transparent);
	}

	.rx-carried-rule.is-open {
		border: 1px solid color-mix(in srgb, var(--color-accent) 30%, var(--color-border-subtle));
		background: color-mix(in srgb, var(--color-bg-tertiary) 45%, transparent);
	}

	.rx-carried-row {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.35rem 0.5rem;
	}

	/* Only the row dims, never the panel under it: a switched-off rule is still one you
	   opened to read. */
	.rx-carried-rule.is-off .rx-carried-row {
		opacity: 0.5;
	}

	.rx-carried-main {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0;
		border: none;
		background: transparent;
		cursor: pointer;
		text-align: left;
	}

	.rx-carried-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 0.14rem;
	}

	.rx-carried-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-ui);
		font-size: 0.8rem;
		color: var(--color-text-secondary);
	}

	.rx-carried-main :global(.rx-chevron) {
		flex-shrink: 0;
		color: var(--color-text-muted);
		transition: transform 160ms ease;
	}

	.rx-carried-rule.is-open .rx-carried-main :global(.rx-chevron) {
		transform: rotate(180deg);
	}

	/* Sits opposite the copy button in the read-only footer, so the one action there arrives
	   with the sentence that says what it costs. */
	.rx-carried-note {
		flex: 1;
		min-width: 12rem;
		margin: 0;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		line-height: 1.45;
		color: var(--color-text-muted);
	}

	/* --- Header --- */

	.rx-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
		flex-wrap: wrap;
	}

	.rx-title {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
	}

	.rx-title .card-title {
		white-space: nowrap;
	}

	.rx-count {
		flex-shrink: 0;
		font-family: var(--font-ui);
		font-size: 0.6rem;
		font-weight: 650;
		letter-spacing: 0.02em;
		color: var(--color-text-muted);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-full);
		padding: 0.08rem 0.42rem;
	}

	.rx-tools {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}

	.rx-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.38rem 0.7rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border);
		background: color-mix(in srgb, var(--color-bg-tertiary) 52%, transparent);
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 0.74rem;
		font-weight: 600;
		cursor: pointer;
		transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
	}

	.rx-btn:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 80%, transparent);
		color: var(--color-text-primary);
	}

	.rx-btn:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.rx-btn-primary {
		border-color: color-mix(in srgb, var(--color-accent) 45%, transparent);
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		color: var(--color-accent);
	}

	.rx-btn-primary:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-accent) 20%, transparent);
		border-color: color-mix(in srgb, var(--color-accent) 60%, transparent);
		color: var(--color-accent);
	}

	.rx-btn-danger:hover:not(:disabled) {
		color: var(--color-error);
		border-color: color-mix(in srgb, var(--color-error) 45%, transparent);
		background: color-mix(in srgb, var(--color-error) 8%, transparent);
	}

	/* --- Empty state --- */

	/* Positioning shell only: ui/EmptyState owns the orb, the heading, the copy
	   measure and the action row. */
	.rx-empty {
		display: flex;
		flex-direction: column;
		align-items: center;
		padding: 1.6rem 1rem;
		text-align: center;
	}

	.rx-empty-hint {
		font-family: var(--font-ui);
		font-size: 0.66rem;
		color: var(--color-text-muted);
		opacity: 0.8;
		margin: 0;
	}

	/* --- Rule list --- */

	.rx-list {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		min-height: 0.5rem;
	}

	.rx-rule {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: color-mix(in srgb, var(--color-bg-tertiary) 52%, transparent);
		transition: border-color 140ms ease, background-color 140ms ease;
	}

	.rx-rule:hover {
		border-color: var(--color-border);
	}

	.rx-rule-open {
		border-color: color-mix(in srgb, var(--color-accent) 35%, var(--color-border-subtle));
		background: color-mix(in srgb, var(--color-bg-tertiary) 70%, transparent);
	}

	.rx-row {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		padding: 0.5rem 0.6rem;
		min-height: 2.9rem;
	}

	.rx-grip {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text-muted);
		cursor: grab;
		opacity: 0.6;
		transition: opacity 120ms ease, color 120ms ease;
	}

	.rx-grip:hover {
		opacity: 1;
		color: var(--color-text-secondary);
	}

	.rx-rule-main {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0;
		border: none;
		background: transparent;
		cursor: pointer;
		text-align: left;
	}

	.rx-rule-text {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 0.14rem;
		transition: opacity 140ms ease;
	}

	.rx-rule-off .rx-rule-text,
	.rx-rule-off :global(.rx-routing) {
		opacity: 0.55;
	}

	.rx-rule-name {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
	}

	.rx-rule-desc {
		font-family: var(--font-ui);
		font-size: 0.68rem;
		line-height: 1.35;
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rx-name-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--font-ui);
		font-size: 0.82rem;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.rx-pill {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		gap: 0.22rem;
		padding: 0.05rem 0.4rem;
		border-radius: var(--radius-full);
		font-family: var(--font-ui);
		font-size: 0.6rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.rx-pill-error {
		background: color-mix(in srgb, var(--color-error) 14%, transparent);
		color: var(--color-error);
	}

	.rx-pill-warn {
		background: color-mix(in srgb, var(--color-warning) 14%, transparent);
		color: var(--color-warning);
	}

	.rx-rule-main :global(.rx-chevron) {
		flex-shrink: 0;
		color: var(--color-text-muted);
		transition: transform 160ms ease;
	}

	.rx-rule-open .rx-rule-main :global(.rx-chevron) {
		transform: rotate(180deg);
	}

	/* --- Folders --- */

	.rx-folder {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.rx-folder.is-off .rx-folder-main {
		opacity: 0.55;
	}

	.rx-folder-name {
		flex: 1;
		min-width: 0;
	}

	.rx-folder-main.is-collapsed :global(.rx-chevron) {
		transform: rotate(-90deg);
	}

	.rx-folder-input {
		flex: 1;
		min-width: 0;
		padding: 0.25rem 0.45rem;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-accent);
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 0.82rem;
	}

	.rx-icon-btn {
		flex-shrink: 0;
		display: inline-flex;
		padding: 0.25rem;
		border: none;
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
	}

	.rx-icon-btn:hover {
		color: var(--color-text-primary);
	}

	.rx-folder-body {
		position: relative;
		padding: 0 0.45rem 0.45rem 1.1rem;
	}

	.rx-folder-list {
		min-height: 2.4rem;
	}

	.rx-folder-hint {
		position: absolute;
		inset: 0 0 0.45rem;
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0;
		pointer-events: none;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		color: var(--color-text-muted);
	}

	.rx-move {
		max-width: 11rem;
	}

	/* --- Inline editor --- */

	/* The frame is the host's; regex/RegexRuleEditor owns everything inside it. */
	.rx-editor-shell {
		padding: 0.65rem;
		border-top: 1px solid var(--color-border-subtle);
	}

	/* --- Editor footer --- */

	.rx-foot-group {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}

	.rx-order-note {
		font-family: var(--font-ui);
		font-size: 0.68rem;
		color: var(--color-text-muted);
		margin: 0;
		text-align: center;
	}

	/* --- Width tiers (the card's width, not the viewport's) --- */

	@container (max-width: 26rem) {
		.rx-tools .rx-btn:not(.rx-btn-primary) .rx-btn-label {
			display: none;
		}

		.rx-tools .rx-btn:not(.rx-btn-primary) {
			padding: 0.38rem 0.5rem;
		}

		.rx-row {
			gap: 0.45rem;
			padding: 0.5rem 0.55rem;
		}

		.rx-editor-shell {
			padding: 0.55rem;
		}
	}
</style>
