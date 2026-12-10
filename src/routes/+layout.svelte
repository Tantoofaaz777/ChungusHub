<script lang="ts">
	import '../app.css';
	import '../chat-highlights.css';
	import { onMount } from 'svelte';
	import { protectTouchRanges } from '#lib/services/touch-ranges.ts';
	import { installTapRescue } from '#lib/services/tap-rescue.ts';

	onMount(() => protectTouchRanges(document));
	onMount(() => installTapRescue(document));

	let { children } = $props();
</script>

{@render children()}
