<script lang="ts">
	import { onMount } from 'svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { readAloudStore as reader } from '#lib/stores/read-aloud.svelte.ts';
	import { uiStore } from '#lib/stores/ui.svelte.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import type { ReadingCommand } from '#lib/services/android-client.ts';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	function settings() {
		if (uiStore.guardBlocksNav()) return;
		uiStore.gotoSettingsPage('tts');
		uiStore.openSettings(() => lorebookStore.flush());
	}
	const active = $derived(reader.state.phase === 'playing' || reader.state.phase === 'preparing');
	async function command(value: ReadingCommand) {
		try { await reader.command(value); }
		catch (error) { toastStore.failed('control the reader', error); }
	}
	// ===== Touch layout: the side pill =====
	// A full-width row above the header is a whole band of the story given to three buttons.
	// On a phone the player is a pill held to the right edge just under the header, floating
	// over the story's top corner, and its grip slides it into the edge, leaving play/pause.
	// Every reading starts tucked away, as grip and play/pause: the reader opened it to
	// listen, and the rest of the controls are one drag or tap on the grip away.
	let collapsed = $state(true);
	function setCollapsed(value: boolean) {
		collapsed = value;
	}
	$effect(() => {
		if (reader.state.phase === 'idle') collapsed = true;
	});

	// The pill sits where the transcript's jump-to-first button floats (top right, just under
	// the header), so while it is up it tells the page how much room it takes there and the
	// button moves down below it (MessageList's .scroll-jump-first).
	const pillShown = $derived(reader.available && reader.state.phase !== 'idle' && !viewport.desktopLayout);
	$effect(() => {
		const root = document.documentElement;
		if (pillShown) root.style.setProperty('--reading-pill-room', '3.5rem');
		else root.style.removeProperty('--reading-pill-room');
		return () => root.style.removeProperty('--reading-pill-room');
	});

	// The grip is the only part that drags, like a sheet's: toward the edge folds the pill
	// away, away from it brings it back, a tap flips it, and a long press opens the voice
	// settings (the pill has no room for a fifth button).
	const DRAG_PX = 24;
	const HOLD_MS = 500;
	let grip: { id: number; x: number; moved: boolean; held: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
	function gripDown(event: PointerEvent) {
		if (!event.isPrimary || grip) return;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		const press = { id: event.pointerId, x: event.clientX, moved: false, held: false, timer: setTimeout(() => {
			if (grip !== press || press.moved) return;
			press.held = true;
			settings();
		}, HOLD_MS) };
		grip = press;
	}
	function gripMove(event: PointerEvent) {
		if (!grip || event.pointerId !== grip.id || grip.held) return;
		const dx = event.clientX - grip.x;
		if (Math.abs(dx) < DRAG_PX) return;
		grip.moved = true;
		clearTimeout(grip.timer);
		if (dx > 0 && !collapsed) setCollapsed(true);
		else if (dx < 0 && collapsed) setCollapsed(false);
	}
	function gripUp(event: PointerEvent) {
		if (!grip || event.pointerId !== grip.id) return;
		clearTimeout(grip.timer);
		const tap = !grip.moved && !grip.held && event.type === 'pointerup';
		grip = null;
		if (tap) setCollapsed(!collapsed);
	}
	function gripKey(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			setCollapsed(!collapsed);
		}
	}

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

{#if reader.available && reader.state.phase !== 'idle' && !viewport.desktopLayout}
	{const blocked = $derived(reader.busy || reader.state.phase === 'error')}
	<div class={['reading-pill', { 'is-collapsed': collapsed }]} role="region" aria-label="Read aloud player">
		<div
			class="reading-grip"
			role="button"
			tabindex="0"
			aria-label={collapsed ? 'Show reading controls' : 'Hide reading controls'}
			aria-expanded={!collapsed}
			title="Drag to the edge to tuck away · Hold for voice settings"
			data-no-tap-rescue
			onpointerdown={gripDown}
			onpointermove={gripMove}
			onpointerup={gripUp}
			onpointercancel={gripUp}
			onkeydown={gripKey}
			oncontextmenu={(event) => event.preventDefault()}
		><span class="reading-grip-bar"></span></div>
		<!-- Always mounted, so folding animates: the wings close to nothing and fade, and
		     while closed they are inert, out of the tab order and the reader's reach. -->
		<div class="pill-wing" inert={collapsed}>
			<button type="button" class="pill-btn" disabled={blocked} onclick={() => command('previous')} aria-label="Previous sentence"><Icon name="skipBack" class="w-4 h-4" /></button>
		</div>
		<button type="button" class="pill-btn pill-main" disabled={blocked} onclick={() => command(active ? 'pause' : 'play')} aria-label={active ? 'Pause reading' : 'Resume reading'}><Icon name={active ? 'pause' : 'play'} class="w-4 h-4" /></button>
		<div class="pill-wing pill-wing-end" inert={collapsed}>
			<button type="button" class="pill-btn" disabled={blocked || (!!reader.state.total && reader.state.sentence === reader.state.total)} onclick={() => command('next')} aria-label="Next sentence"><Icon name="skipForward" class="w-4 h-4" /></button>
			<button type="button" class="pill-btn pill-stop" disabled={reader.busy} onclick={() => command('stop')} aria-label="Stop reading"><Icon name="close" class="w-3.5 h-3.5" /></button>
		</div>
	</div>
	{#if reader.state.error && !collapsed}<p class="reading-pill-error" role="alert">{reader.state.error}</p>{/if}
{:else if reader.available && reader.state.phase !== 'idle'}
	<div class="read-aloud-bar" role="region" aria-label="Read aloud player">
		<div class="reading-row">
			<button type="button" class="reading-settings" onclick={settings} title="TTS settings" aria-label="TTS settings"><Icon name="settings" class="w-3.5 h-3.5" /></button>
			<div class="reading-controls" role="group" aria-label="Reading controls">
				<button type="button" disabled={reader.busy || reader.state.phase === 'error'} onclick={() => command('previous')} title="Previous sentence" aria-label="Previous sentence"><Icon name="skipBack" class="w-3.5 h-3.5" /></button>
				<button type="button" disabled={reader.busy || reader.state.phase === 'error'} onclick={() => command(active ? 'pause' : 'play')} title={active ? 'Pause' : 'Play'} aria-label={active ? 'Pause reading' : 'Resume reading'}><Icon name={active ? 'pause' : 'play'} class="w-3.5 h-3.5" /></button>
				<button type="button" disabled={reader.busy || reader.state.phase === 'error' || (!!reader.state.total && reader.state.sentence === reader.state.total)} onclick={() => command('next')} title="Next sentence" aria-label="Next sentence"><Icon name="skipForward" class="w-3.5 h-3.5" /></button>
			</div>
			<button type="button" class="reading-stop" disabled={reader.busy} onclick={() => command('stop')} title="Stop reading" aria-label="Stop reading"><Icon name="close" class="w-3.5 h-3.5" /></button>
		</div>
		{#if reader.state.error}<p class="reading-error" role="alert">{reader.state.error}</p>{/if}
	</div>
{/if}

<style>
	.read-aloud-bar { flex-shrink:0; display:flex; flex-direction:column; border-bottom:1px solid var(--color-border); background:var(--color-bg-secondary); font-family:var(--font-ui); }
	/* Match TitleBar's column, inset, icon width, padding and borders so all five
	   controls share its button centers, including when the chat column is capped. */
	.reading-row { width:100%; max-width:var(--chat-col-max); margin:0 auto; padding:.35rem .5rem; display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; }
	.reading-settings { justify-self:start; }
	.reading-stop { justify-self:end; }
	.reading-controls { display:inline-flex; align-items:center; justify-content:center; gap:.25rem; }
	.reading-error { max-width:var(--chat-col-max); margin:0 auto .35rem; padding:0 .5rem; font-size:.7rem; color:var(--color-text-muted); text-align:center; overflow-wrap:anywhere; }
	button { display:flex; flex-shrink:0; align-items:center; justify-content:center; height:2.5rem; padding:0 .5rem; border:1px solid transparent; border-radius:var(--radius-md); color:var(--color-accent); }
	button:hover { background:var(--color-bg-tertiary); }
	button:disabled { opacity:.35; }

	/* Below the chat header (3.5rem) with a little air, against the right edge. The glass is
	   the floating composer's, so the things that float over the story read as one family. */
	.reading-pill { position:absolute; z-index:30; top:4rem; right:0; display:flex; align-items:center; padding:.3125rem .5rem .3125rem 0;
		border:1px solid color-mix(in srgb, var(--color-border) 78%, transparent); border-right:0; border-radius:999px 0 0 999px;
		background:color-mix(in srgb, var(--color-input-bg) 86%, transparent); -webkit-backdrop-filter:var(--backdrop-blur); backdrop-filter:var(--backdrop-blur);
		box-shadow:var(--shadow-md); font-family:var(--font-ui); transition:padding-right 260ms cubic-bezier(0.2, 0, 0, 1); }
	.reading-pill.is-collapsed { padding-right:.375rem; }
	.reading-grip { align-self:stretch; display:flex; align-items:center; justify-content:center; width:1.75rem; touch-action:none; cursor:grab; }
	.reading-grip-bar { width:.1875rem; height:1.25rem; border-radius:999px; background:var(--color-border-raised); }
	/* The wings fold to nothing on either side of play/pause. Their spacing lives inside
	   them, so a closed wing leaves no gap behind; max-width rather than width, because what
	   they hold sizes them. */
	.pill-wing { display:flex; align-items:center; gap:.375rem; max-width:7rem; overflow:hidden; padding-right:.375rem;
		transition:max-width 260ms cubic-bezier(0.2, 0, 0, 1), padding 260ms cubic-bezier(0.2, 0, 0, 1), opacity 180ms ease; }
	.pill-wing-end { padding-right:0; padding-left:.375rem; }
	.is-collapsed .pill-wing { max-width:0; padding:0; opacity:0; }
	@media (prefers-reduced-motion: reduce) {
		.reading-pill, .pill-wing { transition:none; }
	}
	/* Each control on a disc of its own, so it stands off the pill rather than as a bare
	   glyph. The discs are glass on glass: a faint see-through tint with a light rim over the
	   pill's own frosted fill, and play/pause the accent in the same see-through recipe. */
	.pill-btn { flex-shrink:0; width:2.5rem; height:2.5rem; padding:0; border-radius:999px; color:var(--color-text-primary);
		border:1px solid color-mix(in srgb, var(--color-text-primary) 16%, transparent);
		background:color-mix(in srgb, var(--color-text-primary) 7%, transparent); }
	.pill-btn:hover { background:color-mix(in srgb, var(--color-text-primary) 11%, transparent); }
	.pill-main { color:var(--color-on-accent); border-color:color-mix(in srgb, var(--color-accent) 70%, transparent);
		background:color-mix(in srgb, var(--color-accent) 58%, transparent); }
	.pill-main:hover { background:color-mix(in srgb, var(--color-accent) 66%, transparent); }
	.pill-stop { width:2.25rem; height:2.25rem; color:var(--color-text-muted); }
	.reading-pill-error { position:absolute; z-index:30; top:7.25rem; right:.5rem; max-width:16rem; margin:0; padding:.375rem .625rem; border-radius:var(--radius-md);
		background:color-mix(in srgb, var(--color-input-bg) 92%, transparent); border:1px solid var(--color-border); font-family:var(--font-ui); font-size:.7rem; color:var(--color-text-muted); overflow-wrap:anywhere; }
</style>
