<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { panelActivity, providePanelActivity } from './panelActivity';
	import { reducedMotion, screenShift, SCREEN_EASING, SCREEN_ENTER_MS } from './surface-motion';

	// An animated outer shell can keep painting the last view while activity stops now.
	// `enterFrom`, when given, is the step that brought this view on (+1 from the right, -1
	// from the left, 0 for none): the view then slides that short way in as it fades, the
	// way the touch screens do. The view it replaces simply goes, since the two never
	// share the space.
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
		if (!now || before !== false || !enterFrom || !view || reducedMotion(view) || typeof view.animate !== 'function') return;
		const step = untrack(enterFrom);
		if (!step) return;
		view.animate(
			[{ opacity: 0, transform: `translateX(${screenShift(step, 'in')}%)` }, { opacity: 1, transform: 'none' }],
			{ duration: SCREEN_ENTER_MS, easing: SCREEN_EASING }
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
