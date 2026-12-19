<script lang="ts">
	/**
	 * The touch layout's scrollbar: one thin thumb for the whole app, drawn by us because the
	 * Android WebView paints its own overlay bar over any styling. Whatever scrolls, the thumb
	 * moves onto its right edge and tracks it, then fades out once the scrolling stops. One
	 * capturing listener and one transform per frame, so it costs the same in a tall
	 * transcript as anywhere else, and it reaches surfaces nobody wired it into.
	 *
	 * Only scrolling the reader does shows it: a finger or a wheel, and the fling that carries
	 * on after the finger lifts. Scrolls the app makes itself (the transcript following a
	 * reply as it streams, focus bringing a field into view, a panel restoring its place)
	 * stay quiet, as do boxes that clip rather than scroll.
	 */
	import { onMount } from 'svelte';

	const MIN_THUMB = 28; // px: still a target the eye can find on a very long page
	const EDGE = 3; // px between the thumb and the scroller's right edge
	const IDLE_MS = 900;
	const FLING_MS = 1200; // how long after the finger lifts a scroll still counts as the reader's

	let thumb = $state<HTMLDivElement>();
	let shown = $state(false);

	onMount(() => {
		if (!thumb) return;
		const node = thumb;
		// Fixed to the viewport: a transformed or filtered ancestor would make it relative to
		// that ancestor instead, so it lives on the body.
		document.body.appendChild(node);
		document.documentElement.classList.add('own-scrollbar');

		const lastTop = new WeakMap<Element, number>();
		let touching = false;
		let lastInput = 0;
		const touchStart = () => { touching = true; lastInput = performance.now(); };
		const touchEnd = () => { touching = false; lastInput = performance.now(); };
		const wheel = () => { lastInput = performance.now(); };
		const byReader = () => touching || performance.now() - lastInput < FLING_MS;
		let target: Element | null = null;
		let frame = 0;
		let idle = 0;
		let height = -1;

		function paint() {
			frame = 0;
			const el = target;
			if (!el || !el.isConnected) { shown = false; return; }
			const range = el.scrollHeight - el.clientHeight;
			if (range < 1) { shown = false; return; }
			const rect = el.getBoundingClientRect();
			const track = el.clientHeight;
			const size = Math.max(MIN_THUMB, Math.round(track * track / el.scrollHeight));
			if (size !== height) { node.style.height = `${size}px`; height = size; }
			const y = rect.top + el.clientTop + (el.scrollTop / range) * (track - size);
			const x = rect.left + el.clientLeft + el.clientWidth - EDGE - node.offsetWidth;
			node.style.transform = `translate(${x}px, ${y}px)`;
			shown = true;
		}

		function onScroll(event: Event) {
			const el = event.target instanceof Element ? event.target : document.scrollingElement;
			if (!el) return;
			// Only vertical travel: a sideways chip row scrolls too, and has no bar to show.
			const top = el.scrollTop;
			if (lastTop.get(el) === top) return;
			lastTop.set(el, top);
			// A long fling outlasts FLING_MS; it stays the reader's while it keeps the thumb up.
			if (!byReader() && !(shown && el === target)) return;
			if (el !== document.scrollingElement && /^(hidden|clip)$/.test(getComputedStyle(el).overflowY)) return;
			lastInput = performance.now();
			target = el;
			if (!frame) frame = requestAnimationFrame(paint);
			clearTimeout(idle);
			idle = window.setTimeout(() => { shown = false; }, IDLE_MS);
		}

		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		document.addEventListener('touchstart', touchStart, { capture: true, passive: true });
		document.addEventListener('touchend', touchEnd, { capture: true, passive: true });
		document.addEventListener('touchcancel', touchEnd, { capture: true, passive: true });
		document.addEventListener('wheel', wheel, { capture: true, passive: true });
		return () => {
			document.removeEventListener('scroll', onScroll, { capture: true });
			document.removeEventListener('touchstart', touchStart, { capture: true });
			document.removeEventListener('touchend', touchEnd, { capture: true });
			document.removeEventListener('touchcancel', touchEnd, { capture: true });
			document.removeEventListener('wheel', wheel, { capture: true });
			document.documentElement.classList.remove('own-scrollbar');
			cancelAnimationFrame(frame);
			clearTimeout(idle);
			node.remove();
		};
	});
</script>

<div bind:this={thumb} class={['scroll-indicator', { 'is-shown': shown }]} aria-hidden="true"></div>

<style>
	.scroll-indicator {
		position: fixed;
		top: 0;
		left: 0;
		z-index: 400;
		width: 3px;
		height: 0;
		border-radius: 999px;
		background: var(--color-text-muted);
		opacity: 0;
		pointer-events: none;
		transition: opacity 280ms ease;
		will-change: transform;
	}

	.scroll-indicator.is-shown {
		opacity: 0.45;
		transition-duration: 120ms;
	}
</style>
