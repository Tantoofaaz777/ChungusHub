<script lang="ts">
	import { onMount } from 'svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Select from '#lib/components/ui/Select.svelte';
	import { db } from '#lib/services/database.ts';
	import { llmService } from '#lib/services/llm/provider.ts';
	import { DEFAULT_VERTEX_LOCATION, isVertexLocation, MAX_VERTEX_CREDENTIAL_BYTES, supportsVertexFlexModel, VERTEX_LOCATIONS, type VertexConnectionStatus } from '#shared/vertex.ts';

	let { connectionId, model, onconfiguration }: {
		connectionId: string; model: string; onconfiguration: (configured: boolean) => void;
	} = $props();
	const fieldId = $props.id();
	let picker: HTMLInputElement;
	let configuration = $state<VertexConnectionStatus>({ location: DEFAULT_VERTEX_LOCATION, serviceTier: 'standard', projectId: null });
	let flex = $derived(configuration.serviceTier === 'flex');
	let incompatibleModel = $derived(flex && !!model.trim() && !supportsVertexFlexModel(model));
	let busy = $state(true);
	let actionError = $state('');
	let result = $state<{ model: string; error?: string } | null>(null);
	let visibleResult = $derived(result?.model === model ? result : null);
	let active = false;

	function applyConfiguration(value: VertexConnectionStatus, refreshModels = true) {
		if (!active) return;
		configuration = value;
		if (refreshModels) onconfiguration(!!value.projectId);
	}

	onMount(() => {
		active = true;
		void db.getVertexConnection(connectionId).then(applyConfiguration)
			.catch(error => { actionError = error instanceof Error ? error.message : 'Could not load the Vertex connection.'; })
			.finally(() => { busy = false; });
		return () => { active = false; };
	});

	async function updateConfiguration(update: () => Promise<VertexConnectionStatus>, refreshModels = true) {
		if (busy) return;
		busy = true;
		actionError = '';
		result = null;
		try { applyConfiguration(await update(), refreshModels); }
		catch (error) { actionError = error instanceof Error ? error.message : 'Could not save the Vertex connection.'; }
		finally { busy = false; }
	}

	function upload(event: Event & { currentTarget: HTMLInputElement }) {
		const file = event.currentTarget.files?.[0];
		event.currentTarget.value = '';
		if (!file) return;
		void updateConfiguration(async () => {
			if (file.size > MAX_VERTEX_CREDENTIAL_BYTES) throw new Error('Choose a Google service account JSON file up to 64 KiB.');
			return db.setVertexConnection(connectionId, { serviceAccountJson: await file.text() });
		});
	}

	function changeLocation(event: Event & { currentTarget: HTMLSelectElement }) {
		const location = event.currentTarget.value;
		if (isVertexLocation(location)) void updateConfiguration(() => db.setVertexConnection(connectionId, { location }));
		event.currentTarget.value = configuration.location;
	}

	function changeServiceTier(event: Event & { currentTarget: HTMLSelectElement }) {
		const serviceTier = event.currentTarget.value;
		if (serviceTier === 'standard' || serviceTier === 'flex') {
			void updateConfiguration(() => db.setVertexConnection(connectionId, { serviceTier }), false);
		}
		event.currentTarget.value = configuration.serviceTier;
	}

	async function testConnection() {
		if (busy || !configuration.projectId || !model.trim() || incompatibleModel) return;
		const testedModel = model;
		busy = true;
		actionError = '';
		result = null;
		try {
			const { valid, error } = await llmService.validateConnection(connectionId, 'vertexai', testedModel);
			result = { model: testedModel, error: valid ? undefined : error || 'Vertex AI could not generate a test reply.' };
		} catch (error) {
			result = { model: testedModel, error: error instanceof Error ? error.message : 'The Vertex connection test failed.' };
		} finally { busy = false; }
	}
</script>

<div class="vertex-connection" data-setting="vertex-credentials">
	<div class="vertex-field">
		<span class="vertex-label">Service account JSON</span>
		<input type="file" class="sr-only" tabindex="-1" aria-label="Vertex service account JSON"
			accept=".json,application/json" bind:this={picker} onchange={upload} disabled={busy} />
		<div class="vertex-row">
			<Button variant="secondary" size="sm" disabled={busy} onclick={() => picker.click()}>
				{configuration.projectId ? 'Replace JSON' : 'Upload JSON'}
			</Button>
			{#if configuration.projectId}
				<span class="vertex-status">Credential configured · {configuration.projectId}</span>
			{/if}
		</div>
	</div>
	<div class="vertex-field">
		<label class="vertex-label" for={fieldId}>Region</label>
		<div class="vertex-row">
			<Select id={fieldId} variant="compact" value={configuration.location} onchange={changeLocation} disabled={busy}>
				{#each VERTEX_LOCATIONS as location (location)}
					<option value={location} disabled={flex && location !== 'global'}>{location}</option>
				{/each}
			</Select>
		</div>
	</div>
	<div class="vertex-field">
		<label class="vertex-label" for={`${fieldId}-tier`}>Service tier</label>
		<div class="vertex-row">
			<Select id={`${fieldId}-tier`} variant="compact" value={configuration.serviceTier} onchange={changeServiceTier} disabled={busy}
				aria-describedby={`${fieldId}-tier-hint`}>
				<option value="standard">Standard</option>
				<option value="flex" disabled={configuration.location !== 'global'}>Flex</option>
			</Select>
			<Button variant="secondary" size="sm" disabled={busy || !configuration.projectId || !model.trim() || incompatibleModel} onclick={testConnection}>Test connection</Button>
		</div>
		{#if incompatibleModel}
			<p id={`${fieldId}-tier-hint`} class="vertex-status text-error" role="alert">Select a model with Flex support, such as Gemini 3.8 Flash.</p>
		{:else}
			<p id={`${fieldId}-tier-hint`} class="vertex-status text-text-muted">
				{flex ? 'Flex responses can take longer.' : 'Flex requires the global region and a supported Gemini model.'}
			</p>
		{/if}
	</div>
	{#if actionError || configuration.error || visibleResult?.error}
		<p class="vertex-status text-error" role="alert">{actionError || configuration.error || visibleResult?.error}</p>
	{:else if busy}
		<p class="vertex-status" role="status">Working…</p>
	{:else if visibleResult}
		<p class="vertex-status text-accent" role="status">Connected to the selected model.</p>
	{/if}
</div>

<style>
	.vertex-connection, .vertex-field { display: grid; gap: .45rem; }
	.vertex-connection { gap: .8rem; font-family: var(--font-ui); }
	.vertex-label { font-size: .75rem; font-weight: 600; color: var(--color-text-secondary); }
	.vertex-row { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
	.vertex-status { font-size: .75rem; overflow-wrap: anywhere; }
</style>
