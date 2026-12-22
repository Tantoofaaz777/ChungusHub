<script lang="ts">
	import { onMount } from 'svelte';
	import ReadingStrip from './ReadingStrip.svelte';
	import { readAloudStore as reader } from '#lib/stores/read-aloud.svelte.ts';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { inChat } from './nav-actions.ts';

	// On a touch screen the chat, Threads and Memory mount the row under their own header,
	// so this one stands down while one of them is in view.
	const underHeader = $derived.by(() => {
		if (viewport.desktopLayout || !inChat() || uiStore.debugPanelOpen) return false;
		const overlay = uiStore.activeOverlay;
		return !overlay || overlay === 'threads' || overlay === 'memory';
	});
	onMount(() => {
		let stopped = false;
		let polling = false;
		let dirty = false;
		const visible = () => document.visibilityState !== 'hidden' && window.ChungusAndroidClient?.foreground !== false;
		async function poll() {
			if (stopped || !visible()) { reader.suspend(); return; }
			if (polling) { dirty = true; return; }
			polling = true;
			try {
				do { dirty = false; await reader.refresh(); } while (dirty && !stopped && visible());
			} catch { /* A locked or suspended WebView refreshes on return. */ }
			finally {
				polling = false;
			}
		}
		void poll();
		window.addEventListener('chungus-android-ready', poll);
		window.addEventListener('chungus-android-lifecycle', poll);
		window.addEventListener('chungus-android-reading', poll);
		document.addEventListener('visibilitychange', poll);
		return () => {
			stopped = true;
			reader.suspend();
			window.removeEventListener('chungus-android-ready', poll);
			window.removeEventListener('chungus-android-lifecycle', poll);
			window.removeEventListener('chungus-android-reading', poll);
			document.removeEventListener('visibilitychange', poll);
		};
	});
</script>

{#if !underHeader}
	<ReadingStrip />
{/if}
