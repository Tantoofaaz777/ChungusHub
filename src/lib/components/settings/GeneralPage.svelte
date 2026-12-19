<script lang="ts">
	import {
		generalSettingsStore,
		type InputHistoryScope,
		type TranscriptLoadMode
	} from '#lib/stores/general-settings.svelte.ts';
	import { inputHistoryStore } from '#lib/stores/inputHistory.svelte.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import InfoTip from '#lib/components/ui/InfoTip.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import PillRow from '#lib/components/ui/PillRow.svelte';
	import { toggleRow } from '#lib/actions/toggleRow.ts';
	import { REASONING_DEPTH_MAX } from '#shared/reasoning-retention.ts';
	import { fromAction } from 'svelte/attachments';

	const SCOPE_OPTIONS: { value: InputHistoryScope; label: string }[] = [
		{ value: 'global', label: 'All chats' },
		{ value: 'chat', label: 'Current chat only' }
	];

	const LOAD_MODE_OPTIONS: { value: TranscriptLoadMode; label: string }[] = [
		{ value: 'scroll', label: 'As I scroll back' },
		{ value: 'button', label: 'With a button' }
	];

	let saveDrafts = $derived(generalSettingsStore.saveDrafts);
	let inputHistory = $derived(generalSettingsStore.inputHistory);
	let historyScope = $derived(generalSettingsStore.inputHistoryScope);
	let historyLimit = $derived(generalSettingsStore.inputHistoryLimit);
	let historyCount = $derived(inputHistoryStore.entries.length);
	let transcriptPaging = $derived(generalSettingsStore.transcriptPaging);
	let transcriptPageSize = $derived(generalSettingsStore.transcriptPageSize);
	let transcriptLoadMode = $derived(generalSettingsStore.transcriptLoadMode);
	let autoExpandReasoning = $derived(generalSettingsStore.autoExpandReasoning);
	let settingsSplitView = $derived(generalSettingsStore.settingsSplitView);

	let clearing = $state(false);

	function handleHistoryLimit(event: Event): void {
		const input = event.target as HTMLInputElement;
		const value = Number(input.value);
		if (!Number.isFinite(value)) return;
		generalSettingsStore.setInputHistoryLimit(value);
		// The store clamps; reflect the value that actually stuck.
		input.value = String(generalSettingsStore.inputHistoryLimit);
	}

	function handlePageSize(event: Event): void {
		const input = event.target as HTMLInputElement;
		const value = Number(input.value);
		if (!Number.isFinite(value)) return;
		generalSettingsStore.setTranscriptPageSize(value);
		// The store clamps; reflect the value that actually stuck.
		input.value = String(generalSettingsStore.transcriptPageSize);
	}

	async function clearHistory(): Promise<void> {
		if (clearing) return;
		clearing = true;
		try {
			await inputHistoryStore.clearAll();
		} finally {
			clearing = false;
		}
	}
</script>

<div class="general">
	<section class="card" data-setting="message-interactions">
		<div class="card-head">
			<span class="card-title">Interactions</span>
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<div class="slider-label-wrap">
				<span class="slider-label">Double-click to edit messages</span>
				<InfoTip text="Double-click a message's text, or double-tap on mobile, to open its editor." />
			</div>
			<Toggle
				checked={generalSettingsStore.doubleClickToEdit}
				label="Double-click to edit messages"
				onchange={(on) => generalSettingsStore.setDoubleClickToEdit(on)}
			/>
		</div>
	</section>

	<section class="card" data-setting="message-sending">
		<div class="card-head">
			<span class="card-title">Message Sending</span>
			<InfoTip text="After sending, press the composer button again with an empty box to generate a reply." />
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Send without generating a reply</span>
			<Toggle
				checked={generalSettingsStore.sendWithoutReply}
				onchange={(enabled) => generalSettingsStore.setSendWithoutReply(enabled)}
				label="Send without generating a reply"
			/>
		</div>
	</section>

	<section class="card" data-setting="message-drafts">
		<div class="card-head">
			<span class="card-title">Message Drafts</span>
			<InfoTip
				text="Unsent text in the chat box is kept per chat and synced across your devices until you send it or clear it."
			/>
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Save unsent drafts</span>
			<Toggle
				checked={saveDrafts}
				onchange={(v) => generalSettingsStore.setSaveDrafts(v)}
				label="Save unsent drafts"
			/>
		</div>
	</section>

	<section class="card" data-setting="input-history">
		<div class="card-head">
			<span class="card-title">Input History</span>
			<InfoTip
				text="With the chat box empty, ↑ and ↓ step through messages you've already sent. Keyboard only, and entries outlive the messages and chats they came from."
			/>
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Recall sent messages with ↑ / ↓</span>
			<Toggle
				checked={inputHistory}
				onchange={(v) => generalSettingsStore.setInputHistory(v)}
				label="Recall sent messages with ↑ / ↓"
			/>
		</div>

		{#if inputHistory}
			<div class="sub">
				<span class="section-label">Recall</span>
				<div class="row-block">
					<span class="slider-label">Recall from</span>
					<PillRow
						options={SCOPE_OPTIONS}
						current={historyScope}
						onpick={(v) => generalSettingsStore.setInputHistoryScope(v as InputHistoryScope)}
						label="Recall from"
					/>
				</div>
				<div class="row-block">
					<label for="history-limit" class="slider-label">Max entries kept</label>
					<input
						id="history-limit"
						class="input-base limit-input"
						type="number"
						min="10"
						max="1000"
						value={historyLimit}
						onchange={handleHistoryLimit}
					/>
				</div>
				<div class="history-clear-row">
					<button
						type="button"
						class="history-clear-btn"
						onclick={clearHistory}
						disabled={clearing || historyCount === 0}
					>
						Clear input history
					</button>
					<span class="text-xs font-ui text-text-muted">
						{historyCount} {historyCount === 1 ? 'entry' : 'entries'} stored
					</span>
				</div>
			</div>
		{/if}
	</section>

	<section class="card" data-setting="reasoning">
		<div class="card-head">
			<span class="card-title">Reasoning</span>
			<InfoTip
				text="A reasoning model's thinking lives in a collapsible box above the message, never in the story and never sent back with later prompts."
			/>
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Auto-expand the reasoning box</span>
			<Toggle
				checked={autoExpandReasoning}
				onchange={(v) => generalSettingsStore.setAutoExpandReasoning(v)}
				label="Auto-expand the reasoning box"
			/>
		</div>

		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Automatically clear old reasoning</span>
			<Toggle label="Automatically clear old reasoning"
				checked={generalSettingsStore.autoClearReasoning}
				onchange={(on) => generalSettingsStore.setAutoClearReasoning(on)} />
		</div>
		<div class="slider-block">
			<label class="slider-label" for="reasoning-depth">Reasoning depth</label>
			<input id="reasoning-depth" type="number" class="input-base w-full px-3 py-2 text-sm"
				min="0" max={REASONING_DEPTH_MAX} step="1" value={generalSettingsStore.reasoningDepth}
				onchange={(event) => {
					const input = event.currentTarget;
					if (input.value !== '' && Number.isFinite(input.valueAsNumber)) generalSettingsStore.setReasoningDepth(input.valueAsNumber);
					input.value = String(generalSettingsStore.reasoningDepth);
				}} />
			<p class="field-hint">Keep reasoning in the latest {generalSettingsStore.reasoningDepth} messages, counting both user and AI turns. Swipes share the same position. Use 0 to keep none after generation.</p>
		</div>
	</section>

	<section class="card" data-setting="long-chats">
		<div class="card-head">
			<span class="card-title">Long Chats</span>
			<InfoTip
				text="A chat opens on its newest turns and keeps a limited window rendered as you scroll or jump. Find in chat searches the whole branch."
			/>
		</div>
		<div class="toggle-row" {@attach fromAction(toggleRow)}>
			<span class="slider-label">Load long chats in parts</span>
			<Toggle
				checked={transcriptPaging}
				onchange={(v) => generalSettingsStore.setTranscriptPaging(v)}
				label="Load long chats in parts"
			/>
		</div>

		{#if transcriptPaging}
			<div class="sub">
				<span class="section-label">Loading</span>
				<div class="row-block">
					<label for="transcript-page-size" class="slider-label">Turns in the window</label>
					<input
						id="transcript-page-size"
						class="input-base limit-input"
						type="number"
						min="10"
						max="1000"
						value={transcriptPageSize}
						onchange={handlePageSize}
					/>
				</div>
				<div class="row-block">
					<span class="slider-label">Load adjacent turns</span>
					<PillRow
						options={LOAD_MODE_OPTIONS}
						current={transcriptLoadMode}
						onpick={(v) => generalSettingsStore.setTranscriptLoadMode(v as TranscriptLoadMode)}
						label="Load adjacent turns"
					/>
				</div>
			</div>
		{/if}
	</section>



		<!-- Split view only exists at dock widths (≥76rem): below that Settings is
		     a single centered overlay and the toggle would be inert, so don't pretend
		     it works (the panel is a plain drill-down there). -->
		{#if viewport.canDockSettings && !viewport.desktopLayout}
			<section class="card" data-setting="split-view">
				<div class="card-head">
					<span class="card-title">Settings Panel</span>
					<InfoTip
						text="On wide screens the section list stays docked and pages open in a panel beside it. Off keeps the phone-style drill-down."
					/>
				</div>
				<div class="toggle-row" {@attach fromAction(toggleRow)}>
					<span class="slider-label">Split view on wide screens</span>
					<Toggle
						checked={settingsSplitView}
						onchange={(v) => generalSettingsStore.setSettingsSplitView(v)}
						label="Split view on wide screens"
					/>
				</div>
			</section>
		{/if}
</div>

<style>
	.general {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}

	/* Labeled sub-group inside a card (Recall): a quiet seam + micro label. */
	.sub {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		margin-top: 0.9rem;
		padding-top: 0.8rem;
		border-top: 1px solid color-mix(in srgb, var(--color-border-subtle) 45%, transparent);
	}

	.field-hint {
		margin: 0.3rem 0 0;
		font-family: var(--font-ui);
		font-size: 0.68rem;
		line-height: 1.4;
		color: var(--color-text-muted);
	}

	.row-block {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
	}

	.limit-input {
		width: 100%;
		padding: 0.45rem 0.6rem;
		font-family: var(--font-mono);
		font-size: 0.85rem;
		color: var(--color-text-primary);
	}

	.history-clear-row {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}

	.history-clear-btn {
		padding: 0.45rem 0.8rem;
		border-radius: var(--radius-md);
		border: 1px solid color-mix(in srgb, var(--color-error) 45%, var(--color-border));
		background: transparent;
		color: var(--color-error);
		font-family: var(--font-ui);
		font-weight: 600;
		font-size: 0.78rem;
		cursor: pointer;
		transition: background-color 120ms ease;
	}

	.history-clear-btn:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-error) 12%, transparent);
	}

	.history-clear-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
</style>
