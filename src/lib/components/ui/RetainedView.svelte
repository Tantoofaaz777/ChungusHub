<script lang="ts">
	import type { Snippet } from 'svelte';
	import { panelActivity, providePanelActivity } from './panelActivity';
	import { reducedMotion, SCREEN_IN_MS, SURFACE_EASING } from './surface-motion';

	// An animated outer shell can keep painting the last view while activity stops now.
	// With `fades`, a view brought on by a switch fades in; the view it replaces simply goes,
	// since the two never share the space.
	let { active, present, fades = false, children }: {
		active: boolean; present?: boolean; fades?: boolean; children: Snippet;
	} = $props();
	const parentActive = panelActivity();
	const visible = $derived(active && parentActive());
	let visited = $state(false);
	let view = $state<HTMLDivElement>();
	let wasActive: boolean | undefined;
	providePanelActivity(() => visible);
	$effect(() => { if (visible) visited = true; });
	$effect(() => {
		const now = active;
		const before = wasActive;
		wasActive = now;
		if (!now || before !== false || !fades || !view || reducedMotion(view) || typeof view.animate !== 'function') return;
		view.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SCREEN_IN_MS, easing: SURFACE_EASING });
	});
</script>

<div class="retained-view" bind:this={view} hidden={!(present ?? active)} inert={!visible}>
	{#if visited || visible}{@render children()}{/if}
</div>

<style>
	.retained-view { height:100%; min-height:0; }
	.retained-view[hidden] { display:none !important; }
</style>
