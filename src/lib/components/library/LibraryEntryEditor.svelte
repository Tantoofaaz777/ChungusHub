<script lang="ts">
	import ConfirmDialog from '#lib/components/ui/ConfirmDialog.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import ChatDefaultSelect from './ChatDefaultSelect.svelte';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { connectionStore } from '#lib/stores/connections.svelte.ts';
	import { presetService } from '#lib/services/presets.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { speechSettingsStore as speech, isOfferedLanguage } from '#lib/stores/speech-settings.svelte.ts';
	import EntryFormFields from './EntryFormFields.svelte';
	import CharacterVersionMenu from './CharacterVersionMenu.svelte';
	import CarriedRegexEditor from '#lib/components/promptBuilder/CarriedRegexEditor.svelte';
	import type { RegexRule } from '#lib/utils/regex-rules.ts';
	import LibraryEditorHeader from './LibraryEditorHeader.svelte';
	import ExportDialog from './ExportDialog.svelte';
	import ConvertEntryDialog from './ConvertEntryDialog.svelte';
	import CharacterTokenCountsDialog from './CharacterTokenCountsDialog.svelte';
	import { countCharacterTokens, type CharacterTokenCounts } from '#lib/utils/character-token-counts.ts';
	import { llmService } from '#lib/services/llm/provider.ts';
	import { withTokenizers } from '#lib/tokenizer/loader.ts';
	import type { CharacterTraits, ChatDefaultKey, LibraryEntry } from '#lib/types/library.ts';

	interface Props {
		entryId: string;
		onClose: () => void;
	}

	let { entryId, onClose }: Props = $props();

	let entry = $derived(characterLibraryStore.entries.find((candidate) => candidate.id === entryId));
	// Brand-new entries get explicit Save/Discard; confirmed ones autosave silently.
	let isNew = $derived(!!entry && characterLibraryStore.isUnconfirmedNew(entry.id));
	// Edits land on the entry and the store's debounce carries them out, so "saving" is
	// exactly "a write is still waiting".
	let saving = $derived(!!entry && characterLibraryStore.hasPendingWrite(entry.id));
	let committing = $state(false);
	let savedFlash = $state(false);
	let savedFlashTimer: ReturnType<typeof setTimeout> | null = null;

	function flashSaved() {
		savedFlash = true;
		if (savedFlashTimer) clearTimeout(savedFlashTimer);
		savedFlashTimer = setTimeout(() => (savedFlash = false), 1600);
	}

	let data = $derived(
		entry
			? {
					name: entry.identity.name,
					alias: entry.identity.alias,
					imageUrl: entry.identity.imageUrl,
					portraitFocus: entry.identity.portraitFocus,
					tags: entry.identity.tags,
					traits: entry.data.traits,
					alternateGreetings: entry.data.alternateGreetings,
					lorebookIds: entry.data.lorebookIds
				}
			: null
	);

	function handleLorebookLinksChange(ids: string[]) {
		if (!entry) return;
		void characterLibraryStore.updateData(entry.id, { lorebookIds: ids });
	}

	function handleChatDefaultChange<K extends ChatDefaultKey>(key: K, value: LibraryEntry[K] | null) {
		if (!entry) return;
		characterLibraryStore
			.setChatDefault(entry.id, key, value)
			.catch((error) => toastStore.failed('save what new chats with this character start on', error));
	}

	// Closed by default and per open editor: what a chat starts on is set once and then left
	// alone, so it costs the pane nothing until somebody comes looking for it.
	let defaultsOpen = $state(false);
	const androidVoiceAvailable = speech.available && window.ChungusAndroidClient?.readingNativeVoice === true;

	function toggleDefaults() {
		defaultsOpen = !defaultsOpen;
		if (defaultsOpen && androidVoiceAvailable && !speech.unsaved) void speech.load(true);
	}

	// The card's own find & replace. Closed like the defaults above and for the same reason: it
	// is written once and read rarely. It writes through the debounced identity edit, since the
	// rule editor patches on every keystroke, and it is identity rather than data so that it
	// belongs to the card whichever version is active.
	let rulesOpen = $state(false);

	function handleRegexRulesChange(rules: RegexRule[] | undefined) {
		if (!entry) return;
		characterLibraryStore.scheduleIdentityEdit(entry.id, { regexRules: rules });
	}

	let connectionOptions = $derived(connectionStore.list().map(({ id, name }) => ({ id, name })));
	let presetOptions = $derived(presetService.getAllPresets().map(({ id, name }) => ({ id, name })));

	const typeLabel = 'Character';
	const typeLabelLower = 'character';

	// Typing is debounced; everything below it is a discrete action and writes at once.
	function handleFieldChange(field: 'name' | 'alias', value: string) {
		if (!entry) return;
		characterLibraryStore.scheduleIdentityEdit(entry.id, { [field]: value });
	}

	function handleTraitChange(traitKey: keyof CharacterTraits, value: string) {
		if (!entry) return;
		characterLibraryStore.scheduleDataEdit(entry.id, { traits: { [traitKey]: value } });
	}

	async function handleImageSelect(file: File): Promise<void> {
		if (!entry) return;
		await characterLibraryStore.updateEntryImage(entry.id, file);
	}

	async function handleImageRemove(): Promise<void> {
		if (!entry) return;
		await characterLibraryStore.updateEntryImage(entry.id, null);
	}

	function handleTagsChange(tags: string[]) {
		if (!entry) return;
		void characterLibraryStore.updateTags(entry.id, tags);
	}

	// Debounced, not immediate: the greetings modal reports the whole list on every
	// keystroke in one of them, so this is a typing path wearing a list's clothes.
	function handleAlternateGreetingsChange(greetings: string[]) {
		if (!entry) return;
		characterLibraryStore.scheduleDataEdit(entry.id, { alternateGreetings: greetings });
	}

	let showDeleteConfirm = $state(false);
	let deleteUsage = $state<{ chatCount: number; castCount: number } | null>(null);
	let deleteMessage = $derived.by(() => {
		const name = data?.name || `this ${typeLabelLower}`;
		const base = `Are you sure you want to delete ${name}? This cannot be undone.`;
		if (!deleteUsage || deleteUsage.castCount === 0) return base;
		return `${base} It is currently in ${deleteUsage.chatCount} chat cast(s) (${deleteUsage.castCount} reference(s)); those references will be removed.`;
	});

	async function openDeleteConfirm() {
		deleteUsage = await characterLibraryStore.getEntryUsage(entryId);
		showDeleteConfirm = true;
	}

	async function handleDelete() {
		await characterLibraryStore.deleteEntry(entryId);
		onClose();
	}

	// ---- Autosave ----
	// The store's own debounce IS the autosave; this only says so on screen, flashing
	// "Saved" the moment a pending write lands.
	let wasSaving = false;
	$effect(() => {
		const now = saving;
		if (wasSaving && !now) flashSaved();
		wasSaving = now;
	});

	// On close/unmount, send whatever is still sitting in the debounce window.
	$effect(() => {
		const activeId = entry?.id;
		return () => {
			if (activeId) void characterLibraryStore.flushEntry(activeId);
		};
	});

	// ---- New-entry actions ----
	async function handleSaveNew() {
		if (!entry || committing) return;
		committing = true;
		try {
			await characterLibraryStore.flushEntry(entry.id);
			characterLibraryStore.confirmNewEntry(entry.id);
			flashSaved();
			toastStore.success(`${typeLabel} saved`);
		} finally {
			committing = false;
		}
	}

	async function handleDiscardNew() {
		if (!entry || committing) return;
		committing = true;
		try {
			await characterLibraryStore.deleteEntry(entry.id);
			onClose();
		} finally {
			committing = false;
		}
	}

	// ---- Confirmed-entry actions ----
	// Close the editor, sending any pending edit first.
	async function handleClose() {
		if (entry) await characterLibraryStore.flushEntry(entry.id);
		onClose();
	}

	async function handleToggleFavorite() {
		if (!entry) return;
		await characterLibraryStore.toggleFavorite(entry.id);
	}

	let showExport = $state(false);
	function openExport() {
		if (!entry) return;
		showExport = true;
	}

	let showConvert = $state(false);
	let tokenSnapshot = $state<{ entryId: string; counts: CharacterTokenCounts } | null>(null);

	async function openTokenCounts() {
		if (!entry) return;
		const id = entry.id, model = llmService.getPrimaryModel();
		const data = $state.snapshot(entry.data);
		try {
			const counts = await withTokenizers(() => countCharacterTokens(data.traits, data.alternateGreetings, model));
			if (entryId === id) tokenSnapshot = { entryId: id, counts };
		} catch (error) { toastStore.failed('count tokens', error); }
	}

	async function handleDuplicate() {
		if (!entry) return;
		const copy = await characterLibraryStore.duplicateEntry(entry.id);
		if (copy) toastStore.success(`Duplicated "${copy.identity.name || 'entry'}"`);
	}
</script>

{#if data && entry}
	<!-- Transparent root: the hosting Workspace overlay panel provides the frosted surface. -->
	<div class="flex flex-col h-full">
		<LibraryEditorHeader
			name={data.name}
			fallbackName={`Unnamed ${typeLabel}`}
			{isNew}
			busy={committing}
			saving={committing || saving}
			{savedFlash}
			isFavorite={entry.isFavorite}
			lorebookIds={data.lorebookIds ?? []}
			onLorebookChange={handleLorebookLinksChange}
			onToggleFavorite={handleToggleFavorite}
			onDuplicate={handleDuplicate}
			onDelete={openDeleteConfirm}
			onClose={handleClose}
			onSaveNew={handleSaveNew}
			onDiscardNew={handleDiscardNew}
			onExport={openExport}
			onCountTokens={openTokenCounts}
			entryType="character"
			onConvert={() => (showConvert = true)}
		>
			{#snippet badge()}
				{#if !isNew}
					<CharacterVersionMenu entryId={entry.id} />
				{/if}
			{/snippet}
		</LibraryEditorHeader>

		<!-- Two quiet disclosures, stacked tight while closed: the gap between them is only there
		     once one is open, so a closed pair does not read as two sections of the card. -->
		{#snippet identityPanels()}
			<div>
				{@render regexPanel()}
				{@render chatDefaultsPanel()}
			</div>
		{/snippet}

		<!-- Seeds, not claims: each one stamps a chat at birth and has no say afterwards, so
		     changing anything here never touches a story already under way.
		     It sits at the foot of the identity pane, quiet and closed: what a chat with this
		     character starts on belongs beside who the character IS rather than among the card
		     fields, and it is read far less often than any of them. Deliberately not the accent
		     section headings the card fields wear, since this is not part of the card and the
		     eye should not read it as one more of them. A fourth seed is one more row. -->
		{#snippet chatDefaultsPanel()}
			<div class={defaultsOpen ? 'pb-3' : ''}>
				<button
					type="button"
					class="group w-full flex items-center gap-1.5 py-1 text-text-muted transition-colors"
					onclick={toggleDefaults}
					aria-expanded={defaultsOpen}
				>
					<Icon
						name="chevronDown"
						class="w-3 h-3 shrink-0 transition-transform {defaultsOpen ? '' : '-rotate-90'}"
					/>
					<span class="section-label group-hover:text-text-secondary">New Chat Defaults</span>
				</button>

				{#if defaultsOpen}
					{const connectionId = $derived(entry.defaultConnectionId ?? null)}
					{const connectionLost = $derived(!!connectionId && !connectionOptions.some((option) => option.id === connectionId))}
					{const presetId = $derived(entry.defaultPresetId ?? null)}
					{const presetLost = $derived(!!presetId && !presetOptions.some((option) => option.id === presetId))}
					<div class="mt-2 space-y-3">
						<div>
							<span id="defaultConnectionId-{entryId}-label" class="slider-label block mb-1">Connection</span>
							{#if connectionLost}
								<p class="mb-1 text-xs font-ui text-warning">That connection is gone. New chats use the app's connection.</p>
							{/if}
							<ChatDefaultSelect
								id="defaultConnectionId-{entryId}"
								value={connectionId}
								fallbackLabel="Global"
								fallbackDetail={connectionStore.connectionFor('primary')?.name ?? 'No connection'}
								groupLabel="Connections"
								options={connectionOptions}
								lost={connectionLost}
								onpick={(next) => handleChatDefaultChange('defaultConnectionId', next)}
							/>
						</div>
						<div>
							<span id="defaultPresetId-{entryId}-label" class="slider-label block mb-1">Preset</span>
							{#if presetLost}
								<p class="mb-1 text-xs font-ui text-warning">That preset is gone. New chats use the app's preset.</p>
							{/if}
							<ChatDefaultSelect
								id="defaultPresetId-{entryId}"
								value={presetId}
								fallbackLabel="Global"
								fallbackDetail={presetService.getActiveEffectivePreset()?.name ?? 'No preset'}
								groupLabel="Presets"
								options={presetOptions}
								lost={presetLost}
								onpick={(next) => handleChatDefaultChange('defaultPresetId', next)}
							/>
						</div>
						{#if androidVoiceAvailable}
							<div>
								<span id="android-voice-{entryId}-label" class="slider-label block mb-1">Android TTS voice</span>
								{#if speech.loading}
									<p class="text-xs text-text-muted" role="status">Loading Android voices…</p>
								{:else if speech.error && !speech.unsaved}
									<p class="text-xs text-warning">{speech.error}</p>
									<button type="button" class="text-xs underline" onclick={() => void speech.load(true)}>Retry</button>
								{:else if speech.data}
									{const catalog = $derived(speech.data)}
									{const stored = $derived(entry.defaultAndroidVoice)}
									{const options = $derived(catalog.voices.filter((voice) => isOfferedLanguage(voice.language) || voice.id === stored?.voice).map((voice) => ({
										id: voice.id,
										name: `${voice.languageLabel} · ${voice.id}`
									})))}
									{const lost = $derived(!!stored && (stored.engine !== catalog.engine || !options.some((option) => option.id === stored.voice)))}
									{#if lost}
										<p class="mb-1 text-xs text-warning">That voice is unavailable on this device. Playback uses the device's Android voice here.</p>
									{/if}
									<ChatDefaultSelect
										id="android-voice-{entryId}"
										value={stored?.voice ?? null}
										fallbackLabel="Device settings"
										fallbackDetail={null}
										groupLabel={catalog.engineLabel || 'Android voices'}
										{options}
										{lost}
										onpick={(voice) => handleChatDefaultChange('defaultAndroidVoice', voice ? { engine: catalog.engine, voice } : null)}
									/>
								{/if}
							</div>
						{/if}
						<p class="text-xs font-ui leading-relaxed text-text-muted">
							Only new chats; the ones already going keep what they have. Nothing here is written
							into an exported card.
						</p>
					</div>
				{/if}
			</div>
		{/snippet}

		{#snippet regexPanel()}
			<div class={rulesOpen ? 'pb-3' : ''}>
				<button
					type="button"
					class="group w-full flex items-center gap-1.5 py-1 text-text-muted transition-colors"
					onclick={() => (rulesOpen = !rulesOpen)}
					aria-expanded={rulesOpen}
				>
					<Icon
						name="chevronDown"
						class="w-3 h-3 shrink-0 transition-transform {rulesOpen ? '' : '-rotate-90'}"
					/>
					<span class="section-label group-hover:text-text-secondary">Regex Rules</span>
					{#if entry.identity.regexRules?.length}
						<span class="text-[0.65rem] font-ui text-text-muted tabular-nums">{entry.identity.regexRules.length}</span>
					{/if}
				</button>

				{#if rulesOpen}
					<div class="mt-2 space-y-2">
						<p class="text-xs font-ui leading-relaxed text-text-muted">
							Find &amp; replace this card carries. They run in every chat with this character, after
							your own rules and the preset's, and travel with the card when it is exported.
						</p>
						<CarriedRegexEditor
							owner="character"
							rules={entry.identity.regexRules ?? []}
							onChange={handleRegexRulesChange}
						/>
					</div>
				{/if}
			</div>
		{/snippet}

		<div class="flex-1 panel-scroll">
			<EntryFormFields
					name={data.name}
					alias={data.alias}
					imageUrl={data.imageUrl}
				portraitFocus={data.portraitFocus}
					tags={data.tags}
					traits={data.traits}
					alternateGreetings={data.alternateGreetings}
					entityId={entryId}
					onFieldChange={handleFieldChange}
					onTraitChange={handleTraitChange}
					onImageSelect={handleImageSelect}
					onImageRemove={handleImageRemove}
					onPortraitFocusChange={(focus) =>
						characterLibraryStore.setPortraitFocus(entryId, focus)}
					onTagsChange={handleTagsChange}
					onAlternateGreetingsChange={handleAlternateGreetingsChange}
					identityExtra={identityPanels}
			/>
		</div>

	</div>

	<ConfirmDialog
		open={showDeleteConfirm}
		title="Delete {typeLabel}"
		message={deleteMessage}
		confirmLabel="Delete"
		variant="danger"
		destructive
		onConfirm={() => { showDeleteConfirm = false; handleDelete(); }}
		onCancel={() => (showDeleteConfirm = false)}
	/>

	<ExportDialog
		open={showExport}
		targets={[{ entry, versions: characterLibraryStore.versionsFor(entry.id) }]}
		onClose={() => (showExport = false)}
	/>

	<!-- Folds the active version, which is the content the editor has on screen. -->
	<ConvertEntryDialog {entry} open={showConvert} onClose={() => (showConvert = false)} />
	{#if tokenSnapshot && tokenSnapshot.entryId === entry.id}
		<CharacterTokenCountsDialog counts={tokenSnapshot.counts}
			onClose={() => (tokenSnapshot = null)} />
	{/if}
{/if}
