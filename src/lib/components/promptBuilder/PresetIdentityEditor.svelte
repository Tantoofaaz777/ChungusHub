<!--
  The preset's byline, authored. Everything here is what a reader meets before any control:
  who made it, which version they are holding, the paragraph that opens the page, and the
  one honest sentence about what it was tuned against.
-->
<script lang="ts">
	import { autoResize } from '#lib/actions/autoResize.ts';
	import type { PromptPresetMeta } from '#lib/types/database.ts';

	interface Props {
		meta: PromptPresetMeta | undefined;
		onChange: (meta: PromptPresetMeta | undefined) => void;
	}

	let { meta, onChange }: Props = $props();

	/** Write one field, and drop the whole block once nothing is left in it: an empty
	 *  `meta` object would export as a byline the preset does not actually have. */
	function set(field: keyof PromptPresetMeta, value: string | undefined): void {
		const next: PromptPresetMeta = { ...meta, [field]: value || undefined };
		onChange(Object.values(next).some((v) => v !== undefined) ? next : undefined);
	}
</script>

<div class="pi">
	<div class="pi-grid">
		<div class="pi-field">
			<label for="preset-author" class="pi-label">Author</label>
			<input
				id="preset-author"
				type="text"
				value={meta?.author ?? ''}
				oninput={(e) => set('author', (e.target as HTMLInputElement).value)}
				placeholder="Your name or handle"
				class="input-base w-full px-3 py-2 text-text-primary font-ui text-sm"
			/>
		</div>
		<div class="pi-field">
			<label for="preset-version" class="pi-label">Version</label>
			<input
				id="preset-version"
				type="text"
				value={meta?.version ?? ''}
				oninput={(e) => set('version', (e.target as HTMLInputElement).value)}
				placeholder="e.g. 2.1"
				class="input-base w-full px-3 py-2 text-text-primary font-ui text-sm"
			/>
		</div>
	</div>

	<div class="pi-field">
		<label for="preset-description" class="pi-label">Description</label>
		<textarea
			id="preset-description"
			value={meta?.description ?? ''}
			oninput={(e) => set('description', (e.target as HTMLTextAreaElement).value)}
			use:autoResize={260}
			placeholder="The paragraph that opens Preset Controls. What it does, who it's for, what it expects."
			class="input-base w-full px-3 py-2 text-text-primary font-ui text-sm resize-none"
		></textarea>
	</div>

	<div class="pi-field">
		<label for="preset-written-for" class="pi-label">Written against</label>
		<input
			id="preset-written-for"
			type="text"
			value={meta?.writtenFor ?? ''}
			oninput={(e) => set('writtenFor', (e.target as HTMLInputElement).value)}
			placeholder="e.g. Tuned on Claude Opus at 1.0 temperature, 32k context"
			class="input-base w-full px-3 py-2 text-text-primary font-ui text-sm"
		/>
		<p class="pi-hint">
			The model and settings you actually tuned this on, so a reader knows what they are
			deviating from when their results differ.
		</p>
	</div>
</div>

<style>
	.pi {
		display: flex;
		flex-direction: column;
		gap: 0.85rem;
	}

	.pi-hint {
		margin: 0;
		font-family: var(--font-ui);
		font-size: 0.7rem;
		line-height: 1.45;
		color: var(--color-text-muted);
	}

	.pi-grid {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.75rem;
	}

	@container builder (min-width: 430px) {
		.pi-grid {
			grid-template-columns: 1fr 1fr;
		}
	}

	.pi-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		min-width: 0;
	}

	.pi-label {
		font-family: var(--font-ui);
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--color-text-secondary);
	}
</style>
