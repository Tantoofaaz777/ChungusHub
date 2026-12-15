<script lang="ts">
	/**
	 * Preset Controls as a bottom sheet over the chat, for the touch layout: opened from the
	 * composer beside Author's notes. `fill` pins it to the same height as that sheet, so the
	 * two read as siblings and the form scrolls inside rather than resizing the box. Same page
	 * as the desktop overlay, just hosted in a sheet: closed by the grip or the backdrop.
	 */
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import LazyPanel from '#lib/components/ui/LazyPanel.svelte';
	import { panels } from '#lib/components/layout/panel-loaders.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();
</script>

<Dialog {open} {onClose} size="lg" placement="sheet" hideClose fill bare>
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

	.pcs-host :global(.pcv) {
		flex: 1;
	}
</style>
