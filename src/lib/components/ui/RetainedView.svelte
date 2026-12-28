<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { panelActivity, providePanelActivity } from './panelActivity';
	import { reducedMotion, SURFACE_EASING, VIEW_SLIDE_MS } from './surface-motion';

	// An animated outer shell can keep painting the last view while activity stops now.
	// A view brought on by a switch moves in when `enterFrom` gives the step that brought it
	// (+1 from the right, -1 from the left, 0 for none): it slides that short way as it
	// fades. The view it replaces simply goes, since the two never share the space.
	let { active, present, enterFrom, children }: {
		active: boolean; present?: boolean; enterFrom?: () => number; children: Snippet;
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
		if (!now || before !== false || !view || reducedMotion(view) || typeof view.animate !== 'function') return;
		const step = enterFrom ? untrack(enterFrom) : 0;
		if (!step) return;
		view.animate(
			[{ opacity: 0, transform: `translateX(${step * 20}%)` }, { opacity: 1, transform: 'none' }],
			{ duration: VIEW_SLIDE_MS, easing: SURFACE_EASING }
		);
	});
</script>

<div class="retained-view" bind:this={view} hidden={!(present ?? active)} inert={!visible}>
	{#if visited || visible}{@render children()}{/if}
</div>

<style>
	.retained-view { height:100%; min-height:0; }
	.retained-view[hidden] { display:none !important; }
</style>
