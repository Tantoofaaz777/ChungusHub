<script lang="ts">
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import type { Snippet } from 'svelte';
	import { drawerMotion, drawerScrimMotion, scrimMotion, surfaceMotion, SURFACE_OFFSET } from './surface-motion';
	import Icon, { type IconName } from './Icon.svelte';
	import { fromAction } from 'svelte/attachments';

	const panelActive = panelActivity();
	// A drawer comes in from the edge it is docked to; every other panel rises a little.
	const panelMotion = (node: HTMLElement) => placement === 'left'
		? drawerMotion(node)
		: surfaceMotion(node, { fade: false, offset: SURFACE_OFFSET });
	const backdropMotion = (node: HTMLElement) => placement === 'left' ? drawerScrimMotion(node) : scrimMotion(node);
	type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'editor';
	type DialogPlacement = 'top' | 'center' | 'left' | 'bottom';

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
		 *  action pickers to read as a popup in the middle of the screen. */
		placement?: DialogPlacement;
		/** On the touch layout, a sheet from the bottom edge with its title at the left, whatever
		 *  `placement` and `titleAlign` say for the desktop. */
		sheet?: boolean;
		/** The accessible name of a dialog that draws no title. */
		label?: string;
		/** A dialog that must be answered rather than escaped: no close X, and Escape
		 *  and the backdrop stop dismissing. All three go together on purpose. Leaving
		 *  the X while blocking the key would leave a button on screen that does
		 *  nothing, which is the one thing a control is never allowed to be. Use it
		 *  only where closing would leave the app in a state it cannot work in. */
		dismissible?: boolean;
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
		titleAlign: desktopTitleAlign = 'center',
		titleDivider = true,
		placement: desktopPlacement = 'top',
		sheet = false,
		label,
		dismissible = true,
		bare = false,
		fill = false,
		mobileFullscreen = false,
		children
	}: Props = $props();

	const asSheet = $derived(sheet && !viewport.desktopLayout);
	const placement = $derived(asSheet ? 'bottom' : desktopPlacement);
	const titleAlign = $derived(asSheet ? 'left' : desktopTitleAlign);

	/** The single door: every dismissal route runs through here, so `dismissible`
	 *  cannot be honoured by one of them and forgotten by another. */
	function requestClose(): void {
		if (dismissible) onClose();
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
				// preventScroll: the panel may still be on its way in, and focus would scroll
				// its containers to chase it there.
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

	// A sheet's handle: pulled far enough down it closes, short of that it springs back.
	const PULL_TO_CLOSE = 80;
	let pullFrom: number | null = null;
	function pullStart(e: PointerEvent) {
		if (!dismissible || !e.isPrimary) return;
		pullFrom = e.clientY;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function pullMove(e: PointerEvent) {
		if (pullFrom !== null && dialogEl) dialogEl.style.translate = `0 ${Math.max(0, e.clientY - pullFrom)}px`;
	}
	function pullEnd(e: PointerEvent) {
		if (pullFrom === null) return;
		const pulled = e.clientY - pullFrom;
		pullFrom = null;
		if (e.type === 'pointerup' && pulled > PULL_TO_CLOSE) requestClose();
		else if (dialogEl) dialogEl.style.translate = '';
	}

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
<div bind:this={portalEl} {@attach fromAction(portal)} class="dialog-portal" transition:backdropMotion onoutroend={() => onClosed?.()}>
	<!-- Backdrop -->
	<div
		class={['dialog-scrim fixed inset-0 z-[300] flex justify-center px-3 panel-scroll', mobileFullscreen
			? 'dialog-scrim--mobile-fullscreen'
			: '', {
			'dialog-scrim--centered': placement === 'center',
			'dialog-scrim--left': placement === 'left',
			'dialog-scrim--bottom': placement === 'bottom'
		}]}
		style="background: var(--color-overlay); backdrop-filter: var(--backdrop-blur);"
		onclick={handleBackdropClick}
		onkeydown={handleBackdropKeydown}
		role="dialog"
		aria-modal="true"
		aria-labelledby={title ? titleId : undefined}
		aria-label={title ? undefined : label}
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
				'dialog-panel--left': placement === 'left',
				'dialog-panel--bottom': placement === 'bottom'
			}]}
			style="box-shadow: var(--shadow-lg);"
			bind:this={dialogEl}
			tabindex="-1"
			transition:panelMotion
		>
			{#if placement === 'bottom'}
				<!-- Pointer only: the X and Escape close the sheet for everyone else. -->
				<div class="dialog-grabber" aria-hidden="true" onpointerdown={pullStart} onpointermove={pullMove}
					onpointerup={pullEnd} onpointercancel={pullEnd}></div>
			{/if}

			<!-- Close button - outside scrollable area so it never disappears. Gone
			     entirely while the dialog must be answered, never shown inert. -->
			<!-- A drawer has none: it would sit on its first button. -->
			{#if dismissible && placement !== 'left'}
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
								'pr-8': !!titleIcon && titleAlign === 'left' && dismissible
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
	/* The panel itself takes focus only as the parking spot when nothing in it should. Chrome
	   counts that programmatic focus as visible, which would ring the whole panel in accent. */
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

	/* A drawer: the height of the screen against its left edge, with the rest of the screen
	   left showing to be tapped. Above the phone rules below, which it has to outrank. */
	/* Registered so the drawer's transition can interpolate it instead of flipping halfway. */
	@property --drawer-fade {
		syntax: '<number>';
		inherits: true;
		initial-value: 1;
	}

	.dialog-scrim.dialog-scrim--left {
		/* The inline style paints the overlay; this has to outrank it to fade it. */
		background: color-mix(in srgb, var(--color-overlay) calc(var(--drawer-fade, 1) * 100%), transparent) !important;
		--dialog-inset: 0px;
		justify-content: flex-start;
		padding: 0;
		overflow: hidden;
		scrollbar-gutter: auto;
	}

	.dialog-panel.dialog-panel--left {
		--dialog-max-h: 100dvh;
		width: 82%;
		max-width: 20rem !important;
		height: 100dvh;
		margin-bottom: 0;
		border-width: 0 1px 0 0;
		border-radius: 0;
		/* Part of the screen rather than a card floating on it, so it takes the chat's own
		   ground instead of the lighter float colour. */
		background: var(--color-bg-primary);
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
	}

	/* A sheet: against the bottom edge, the width of a phone, with the screen showing above. */
	.dialog-scrim.dialog-scrim--bottom {
		--dialog-inset: 0px;
		align-items: flex-end;
		padding: 0;
		overflow: hidden;
		scrollbar-gutter: auto;
	}

	.dialog-panel.dialog-panel--bottom {
		--dialog-max-h: 80dvh;
		margin-bottom: 0;
		border-width: 1px 0 0;
		border-radius: var(--radius-lg) var(--radius-lg) 0 0;
		/* The theme's darkest ground, so what sits on the sheet reads lighter than it. */
		background: var(--color-bg-primary);
		backdrop-filter: none;
		-webkit-backdrop-filter: none;
	}

	.dialog-grabber {
		flex-shrink: 0;
		display: grid;
		place-items: center;
		height: 1.25rem;
		cursor: grab;
		touch-action: none;
	}

	.dialog-grabber::before {
		content: '';
		width: 2.5rem;
		height: 0.25rem;
		border-radius: var(--radius-full);
		background: var(--color-border-raised);
	}

	/* The close button keeps its place beside the title, under the handle. */
	.dialog-panel--bottom > button {
		top: 1.5rem;
	}

	@media (max-width: 700px) {
		.dialog-panel {
			/* dvh, never vh: vh measures the viewport with the browser bar retracted, so on a
			   phone a tall panel's foot sits under the bar with no way to scroll it back. */
			--dialog-max-h: 94dvh;
			max-width: 100% !important;
			border-radius: var(--radius-lg);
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
