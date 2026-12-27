<script lang="ts">
	/**
	 * Preset Controls as a popup over the chat, for the touch layout: opened from the composer.
	 * It takes the height of its controls, up to the dialog's cap, past which the form scrolls
	 * inside. Same page as the desktop overlay, just hosted in a dialog.
	 */
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import LazyPanel from '#lib/components/ui/LazyPanel.svelte';
	import { panels } from '#lib/components/layout/panel-loaders.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();
</script>

<Dialog {open} {onClose} title="Preset Controls" size="lg" placement="center" sheet bare>
	<div class="pcs-host">
		<!-- The same lazy loader the desktop overlay uses, so the page stays one chunk. -->
		<LazyPanel load={panels.presetControls} componentProps={{ onNavigate: onClose }} label="preset controls" />
	</div>
</Dialog>

<style>
	.pcs-host {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	/* The dialog carries the page's title, beside its X. */
	.pcs-host :global(.overlay-title) {
		display: none;
	}

	/* The popups' one item surface. Options and tags sit inside a filled card, so they step
	   one shade up from it to stay visible. */
	.pcs-host :global(.pcf-card),
	.pcs-host :global(.pcv-carried),
	.pcs-host :global(.pcv-status),
	.pcs-host :global(.pcv-kit:not(.is-applied)) {
		background: var(--color-bg-tertiary);
	}

	.pcs-host :global(.pcf-card),
	.pcs-host :global(.pcv-kit),
	.pcs-host :global(.pcf-radio) {
		border-radius: var(--radius-md);
	}

	.pcs-host :global(.pcv-kit:not(.is-applied)) {
		border-color: var(--color-border-subtle);
	}

	.pcs-host :global(.pcf-radio:not(.is-selected)),
	.pcs-host :global(.pcf-tag:not(.is-selected)) {
		border-color: var(--color-border-subtle);
		background: color-mix(in srgb, var(--color-text-primary) 6%, var(--color-bg-tertiary));
	}

	.pcs-host :global(.pcv) {
		flex: 1;
	}
</style>
