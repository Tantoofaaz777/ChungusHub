<script lang="ts">
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import type { Snippet } from 'svelte';
	import { scrimMotion, sheetMotion, sheetScrimMotion, surfaceMotion, SURFACE_OFFSET } from './surface-motion';
	import Icon, { type IconName } from './Icon.svelte';
	import { fromAction } from 'svelte/attachments';

	const panelActive = panelActivity();
	// A sheet rises its whole height from the bottom edge (and its backdrop fades for as long
	// as it travels); every other placement keeps the short surface motion.
	const portalMotion = (node: HTMLElement) => placement === 'sheet' ? sheetScrimMotion(node) : scrimMotion(node);
	const panelMotion = (node: HTMLElement) => placement === 'sheet'
		? sheetMotion(node)
		: surfaceMotion(node, { fade: false, offset: SURFACE_OFFSET });
	type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'editor';
	type DialogPlacement = 'top' | 'center' | 'sheet';

	const sizeClasses: Record<DialogSize, string> = {
		sm: 'max-w-sm',
		md: 'max-w-md',
		lg: 'max-w-lg',
		xl: 'max-w-3xl',
		// For a dialog whose subject is machine text rather than prose, where a narrow
		// measure is not a kindness but a second scrollbar.
		'2xl': 'max-w-5xl',
		// The expanded text editor: roomy, with some of the screen still showing around it.
		editor: 'dialog-panel--editor'
	};

	interface Props {
		open: boolean;
		onClose: () => void;
		/** After the closing motion has finished. For an owner that unmounts the dialog once
		 *  it is shut: unmounting at `open = false` would cut the motion off. */
		onClosed?: () => void;
		/** A panel with internal navigation may use Escape to go back before closing.
		 *  The X and backdrop still use onClose. */
		onEscape?: (event: KeyboardEvent) => void;
		title?: string;
		titleIcon?: IconName;
		size?: DialogSize;
		titleAlign?: 'center' | 'left';
		titleDivider?: boolean;
		/** Keep the established near-top position by default, while allowing compact
		 *  action pickers to read as a popup in the middle of the screen. `sheet` rises from
		 *  the bottom edge, full width on a phone and square at the foot, for a touch surface
		 *  opened near the thumb; it takes the height of its content, or the full allowance
		 *  with `fill`. */
		placement?: DialogPlacement;
		/** A dialog that must be answered rather than escaped: no close X, and Escape
		 *  and the backdrop stop dismissing. All three go together on purpose. Leaving
		 *  the X while blocking the key would leave a button on screen that does
		 *  nothing, which is the one thing a control is never allowed to be. Use it
		 *  only where closing would leave the app in a state it cannot work in. */
		dismissible?: boolean;
		/** Leaves out the X alone, for a surface whose backdrop is plainly the way out (a
		 *  sheet over a dimmed screen): the backdrop and Escape still close it. */
		hideClose?: boolean;
		/** Hands the whole panel to the child: no padding of its own and no scroller of its
		 *  own, so a surface that needs a head and a foot standing still around a scrolling
		 *  middle can build one. The child then owns every edge, scrolling included. */
		bare?: boolean;
		/** Take the full height a dialog is allowed instead of the height of the content, so
		 *  the box is the same size whatever it is asked to hold. For a surface that is a place
		 *  to work rather than something to read: one that resized itself per request would
		 *  move its own controls under the pointer between one opening and the next. */
		fill?: boolean;
		/** Remove the dialog inset and fill the dynamic viewport on a phone. Opt-in because a
		 *  short confirmation still benefits from reading as a panel rather than a new page. */
		mobileFullscreen?: boolean;
		children: Snippet;
	}

	let {
		open,
		onClose,
		onClosed,
		onEscape,
		title,
		titleIcon,
		size = 'md',
		titleAlign = 'center',
		titleDivider = true,
		placement = 'top',
		dismissible = true,
		hideClose = false,
		bare = false,
		fill = false,
		mobileFullscreen = false,
		children
	}: Props = $props();

	/** The single door: every dismissal route runs through here, so `dismissible`
	 *  cannot be honoured by one of them and forgotten by another. */
	function requestClose(): void {
		if (dismissible) onClose();
	}

	// Drag the sheet's handle down to close it: past a quarter of its height, or flicked, it
	// goes the rest of the way (the outro starts from where the finger left it); short of
	// that it settles back. Only a dismissible sheet takes the drag.
	const SHEET_CLOSE_FRACTION = 0.25;
	const SHEET_FLICK = 0.6; // px per ms downward
	let sheetDrag: { id: number; startY: number; y: number; t: number; v: number } | null = null;

	function sheetOffset(y: number) {
		return Math.max(0, y - (sheetDrag?.startY ?? y));
	}

	function startSheetDrag(event: PointerEvent) {
		if (!dismissible || !dialogEl || event.button !== 0) return;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		sheetDrag = { id: event.pointerId, startY: event.clientY, y: event.clientY, t: event.timeStamp, v: 0 };
		dialogEl.style.transition = '';
	}

	function moveSheetDrag(event: PointerEvent) {
		if (!sheetDrag || event.pointerId !== sheetDrag.id || !dialogEl) return;
		const dt = event.timeStamp - sheetDrag.t;
		if (dt > 0) sheetDrag.v = (event.clientY - sheetDrag.y) / dt;
		sheetDrag.y = event.clientY;
		sheetDrag.t = event.timeStamp;
		dialogEl.style.setProperty('--sheet-drag', `${sheetOffset(event.clientY)}px`);
	}

	function endSheetDrag(event: PointerEvent) {
		if (!sheetDrag || event.pointerId !== sheetDrag.id || !dialogEl) return;
		const offset = sheetOffset(event.clientY);
		const flicked = event.type === 'pointerup' && sheetDrag.v > SHEET_FLICK && offset > 0;
		sheetDrag = null;
		if (flicked || offset > dialogEl.offsetHeight * SHEET_CLOSE_FRACTION) {
			requestClose();
		} else {
			// Inline rather than a class: the panel's class attribute is rewritten whenever its
			// props change, and would drop one added from here.
			dialogEl.style.transition = 'transform 220ms cubic-bezier(0.2, 0, 0, 1)';
			dialogEl.style.setProperty('--sheet-drag', '0px');
		}
	}

	const visible = $derived(open && panelActive());
	const titleId = `dialog-title-${crypto.randomUUID()}`;
	let dialogEl: HTMLDivElement | null = $state(null);
	let portalEl: HTMLDivElement | null = $state(null);

	const focusableSelector =
		'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls], summary';

	const TEXTLESS_INPUTS = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image']);
	function isTextEntry(el: HTMLElement): boolean {
		if (el instanceof HTMLTextAreaElement || el.isContentEditable) return true;
		return el instanceof HTMLInputElement && !TEXTLESS_INPUTS.has(el.type);
	}

	function getFocusableElements(): HTMLElement[] {
		if (!dialogEl) return [];
		return Array.from(dialogEl.querySelectorAll<HTMLElement>(focusableSelector)).filter(
			(el) => !el.hasAttribute('disabled') && !el.closest('[inert]') && el.offsetParent !== null
		);
	}

	function trapFocus(e: KeyboardEvent) {
		if (e.key !== 'Tab') return;

		const focusable = getFocusableElements();
		if (focusable.length === 0) { e.preventDefault(); dialogEl?.focus(); return; }

		const first = focusable[0];
		const last = focusable[focusable.length - 1];

		if (e.shiftKey && document.activeElement === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && document.activeElement === last) {
			e.preventDefault();
			first.focus();
		}
	}

	// The action removes the portal only after Svelte finishes its outgoing transition.
	function portal(node: HTMLDivElement) {
		document.body.appendChild(node);
		return { destroy: () => node.remove() };
	}

	$effect(() => {
		if (!visible || !portalEl) return;
		const currentPortal = portalEl;
		const previous = document.activeElement as HTMLElement | null;
		let current = true;
		let secondFrame = 0;
		const firstFrame = requestAnimationFrame(() => {
			secondFrame = requestAnimationFrame(() => {
				if (!current || !visible || !isTopmostDialog()) return;
				const focusable = getFocusableElements();
				const preferred = dialogEl?.querySelector<HTMLElement>('[data-dialog-initial-focus]');
				const bodyFirst = focusable.find(el => el.closest('.dialog-body'));
				// preventScroll: the panel may still be on its way in (a sheet rising from below
				// the edge), and focus would scroll its containers to chase it there.
				if (preferred && focusable.includes(preferred)) preferred.focus({ preventScroll: true });
				else {
					// On a touch screen, focusing a text field raises the keyboard over half the
					// dialog, and a dialog opened to look (Author's notes, Steering) is not one
					// opened to type. So the generic first pick passes over text fields there; a
					// dialog whose whole point is typing (a rename) names its field with
					// data-dialog-initial-focus and still gets it.
					const pick = (el: HTMLElement | undefined) => (el && !viewport.desktopLayout && isTextEntry(el) ? undefined : el);
					(pick(bodyFirst) ?? pick(focusable[0]) ?? dialogEl)?.focus({ preventScroll: true });
				}
			});
		});
		return () => {
			current = false;
			cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame);
			const remaining = Array.from(document.body.querySelectorAll<HTMLElement>('.dialog-portal:not([inert])'))
				.filter(node => node !== currentPortal);
			const top = remaining.at(-1);
			if (previous?.isConnected && !previous.closest('[inert]') && (!top || top.contains(previous))) {
				previous.focus({ preventScroll: true });
			}
		};
	});

	function handleBackdropClick(e: MouseEvent) {
		if (e.target === e.currentTarget) {
			requestClose();
		}
	}

	function handleBackdropKeydown(e: KeyboardEvent) {
		// Allow Enter/Space on backdrop to close (keyboard equivalent of click)
		if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
			e.preventDefault();
			requestClose();
		}
	}

	/** Nested dialogs share the window listener. Only the portal painted last may respond,
	 *  otherwise one Escape press dismisses every open layer at once. */
	function isTopmostDialog(): boolean {
		const portals = document.body.querySelectorAll('.dialog-portal:not([inert])');
		return portals[portals.length - 1] === portalEl;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.defaultPrevented || !visible || !isTopmostDialog()) return;
		if (e.key === 'Escape') {
			if (dismissible && onEscape) onEscape(e);
			else requestClose();
			e.preventDefault();
		}
		trapFocus(e);
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if visible}
<div bind:this={portalEl} {@attach fromAction(portal)} class="dialog-portal" transition:portalMotion onoutroend={() => onClosed?.()}>
	<!-- Backdrop -->
	<div
		class={['dialog-scrim fixed inset-0 z-[300] flex justify-center px-3 panel-scroll', mobileFullscreen
			? 'dialog-scrim--mobile-fullscreen'
			: '', {
			'dialog-scrim--centered': placement === 'center',
			'dialog-scrim--sheet': placement === 'sheet'
		}]}
		style="background: var(--color-overlay); backdrop-filter: var(--backdrop-blur);"
		onclick={handleBackdropClick}
		onkeydown={handleBackdropKeydown}
		role="dialog"
		aria-modal="true"
		aria-labelledby={title ? titleId : undefined}
		tabindex="-1"
	>
		<!-- Dialog panel wrapper - non-scrolling container for close button -->
		<div
			class={['dialog-panel surface-float relative w-full', sizeClasses[size], 'mb-8 rounded-[var(--radius-xl)]', bare
				? 'flex flex-col overflow-hidden'
				: '', fill ? 'dialog-panel--fill' : '', mobileFullscreen
				? 'dialog-panel--mobile-fullscreen'
				: '', {
				'dialog-panel--centered': placement === 'center',
				'dialog-panel--sheet': placement === 'sheet'
			}]}
			style="box-shadow: var(--shadow-lg);"
			bind:this={dialogEl}
			tabindex="-1"
			transition:panelMotion
		>
			{#if placement === 'sheet'}
				<!-- A grabber says "this rose from the edge" at a glance, and pulling it down closes
				     the sheet; the strip around it is the grip, wider than the bar a finger hides.
				     A pointer gesture only: the backdrop, the X and Escape stay the other doors. -->
				<div
					class="dialog-handle"
					aria-hidden="true"
					onpointerdown={startSheetDrag}
					onpointermove={moveSheetDrag}
					onpointerup={endSheetDrag}
					onpointercancel={endSheetDrag}
				>
					<div class="dialog-grabber"></div>
				</div>
			{/if}
			<!-- Close button - outside scrollable area so it never disappears. Gone
			     entirely while the dialog must be answered, never shown inert. -->
			{#if dismissible && !hideClose}
				<button
					type="button"
					class="absolute top-3 right-3 icon-btn hover:bg-bg-tertiary z-10"
					onclick={onClose}
					aria-label="Close dialog"
				>
					<Icon name="close" class="w-5 h-5" />
				</button>
			{/if}

			<!-- Scrollable content area, unless the child asked to own its own edges -->
			<div
				class="dialog-body {bare ? 'flex flex-col min-h-0 flex-1' : 'panel-scroll overscroll-contain'}"
			>
				{#if title}
					<div class={['dialog-heading px-5 py-3 border-border-subtle', { 'border-b': titleDivider }]}>
						<h2
							id={titleId}
							class={['dialog-title text-lg font-ui font-semibold text-text-primary', titleIcon ? 'flex items-center gap-2.5' : '', {
								'text-left': titleAlign === 'left',
								'text-center': titleAlign === 'center',
								'justify-center': !!titleIcon && titleAlign === 'center',
								'pr-8': !!titleIcon && titleAlign === 'left' && dismissible && !hideClose
							}]}
						>
							{#if titleIcon}
								<Icon name={titleIcon} class="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
							{/if}
							{title}
						</h2>
					</div>
				{/if}

				{#if bare}
					{@render children()}
				{:else}
					<div class="p-5">
						{@render children()}
					</div>
				{/if}
			</div>
		</div>
	</div>
</div>
{/if}

<style>
	.dialog-portal { position:fixed; inset:0; z-index:300; pointer-events:none; }
	.dialog-scrim { pointer-events:auto; }
	/* The room a panel has, declared where it is actually spent so nothing below has to
	   restate it: this padding, top and bottom, and the panel between them. */
	.dialog-scrim {
		--dialog-inset: 4dvh;
		align-items: flex-start;
		padding-block: var(--dialog-inset);
	}

	.dialog-scrim--centered {
		align-items: center;
		/* A gutter on one side alone would hold the panel off the middle. */
		scrollbar-gutter: stable both-edges;
	}

	/* The ceiling every dialog stands under, declared once so `fill` can reach for exactly it
	   rather than restate the number and drift from it on the phone. */
	.dialog-panel {
		--dialog-max-h: 90dvh;
		max-height: var(--dialog-max-h);
	}

	/* Never taller than the room the scrim leaves it, and without the gap a content-sized
	   dialog keeps under itself: a filling panel that overshoots by a few pixels hands the
	   backdrop a scrollbar of its own, which is a second scroller over one surface. */
	/* The panel itself takes focus only as the parking spot when nothing in it should (a sheet
	   with no X, on a touch screen, where its text fields are passed over). Chrome counts that
	   programmatic focus as visible, which would ring the whole sheet in accent. */
	.dialog-panel:focus-visible {
		outline: none;
	}

	.dialog-panel--fill {
		height: min(var(--dialog-max-h), calc(100dvh - 2 * var(--dialog-inset)));
		margin-bottom: 0;
	}

	.dialog-panel--centered {
		margin-bottom: 0;
	}

	.dialog-scrim--sheet {
		--dialog-inset: 0px;
		align-items: flex-end;
		padding: 0;
		/* A sheet is capped below the screen's height and scrolls its own body, so the scrim
		   never needs to; and while the sheet rises from below the edge, a scrolling scrim
		   would flash a scrollbar for the part still out of view. */
		overflow: hidden;
		scrollbar-gutter: auto;
	}

	.dialog-panel--sheet {
		margin-bottom: 0;
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
		/* Keep the sheet's last row above the home-bar inset. */
		padding-bottom: env(safe-area-inset-bottom, 0px);
	}

	.dialog-panel--sheet {
		transform: translateY(var(--sheet-drag, 0px));
	}

	/* The grip: the bar's own top margin plus as much again below it, taken back with a
	   negative margin so the heading keeps its place. */
	.dialog-handle {
		flex-shrink: 0;
		position: relative;
		z-index: 1;
		padding: 0.5rem 0 0.75rem;
		margin-bottom: -0.75rem;
		touch-action: none;
		cursor: grab;
	}

	.dialog-grabber {
		width: 2.5rem;
		height: 0.25rem;
		margin: 0 auto;
		border-radius: 999px;
		background: var(--color-border-raised);
	}

	.dialog-body {
		max-height: var(--dialog-max-h);
	}

	/* A phone takes the editor full screen; anything wider keeps a margin round it. */
	@media (min-width: 701px) {
		.dialog-panel--editor {
			--dialog-max-h: 80dvh;
			max-width: 900px;
		}
	}

	.dialog-heading {
		flex-shrink: 0;
	}

	@media (max-width: 700px) {
		.dialog-panel {
			/* dvh, never vh: vh measures the viewport with the browser bar retracted, so on a
			   phone a tall panel's foot sits under the bar with no way to scroll it back. */
			--dialog-max-h: 94dvh;
			max-width: 100% !important;
			border-radius: var(--radius-lg);
		}

		.dialog-panel--sheet {
			--dialog-max-h: 90dvh;
			border-radius: var(--radius-xl) var(--radius-xl) 0 0;
		}

		.dialog-scrim--mobile-fullscreen {
			--dialog-inset: 0px;
			padding: 0;
			overflow: hidden;
			scrollbar-gutter: auto;
		}

		.dialog-panel--mobile-fullscreen {
			--dialog-max-h: 100dvh;
			height: 100dvh;
			max-height: 100dvh;
			margin-bottom: 0;
			border: 0;
			border-radius: 0;
		}
	}
</style>
