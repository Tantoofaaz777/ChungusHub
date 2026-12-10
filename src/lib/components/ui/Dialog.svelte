<script lang="ts">
	import { panelActivity } from '#lib/components/ui/panelActivity.ts';
	import type { Snippet } from 'svelte';
	import { scrimMotion, sheetMotion, sheetScrimMotion, surfaceMotion, SURFACE_OFFSET } from './surface-motion';
	import Icon, { type IconName } from './Icon.svelte';

	const panelActive = panelActivity();
	// A sheet rises its whole height from the bottom edge (and its backdrop fades for as long
	// as it travels); every other placement keeps the short surface motion.
	const portalMotion = (node: HTMLElement) => placement === 'sheet' ? sheetScrimMotion(node) : scrimMotion(node);
	const panelMotion = (node: HTMLElement) => placement === 'sheet'
		? sheetMotion(node)
		: surfaceMotion(node, { fade: false, offset: SURFACE_OFFSET });
	type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';
	type DialogPlacement = 'top' | 'center' | 'sheet';

	const sizeClasses: Record<DialogSize, string> = {
		sm: 'max-w-sm',
		md: 'max-w-md',
		lg: 'max-w-lg',
		xl: 'max-w-3xl',
		// For a dialog whose subject is machine text rather than prose, where a narrow
		// measure is not a kindness but a second scrollbar.
		'2xl': 'max-w-5xl'
	};

	interface Props {
		open: boolean;
		onClose: () => void;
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

	const visible = $derived(open && panelActive());
	const titleId = `dialog-title-${crypto.randomUUID()}`;
	let dialogEl: HTMLDivElement | null = $state(null);
	let portalEl: HTMLDivElement | null = $state(null);

	const focusableSelector =
		'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls], summary';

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
				else (bodyFirst ?? focusable[0] ?? dialogEl)?.focus({ preventScroll: true });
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
<div bind:this={portalEl} use:portal class="dialog-portal" transition:portalMotion>
	<!-- Backdrop -->
	<div
		class="dialog-scrim fixed inset-0 z-[300] flex justify-center px-3 panel-scroll {mobileFullscreen
			? 'dialog-scrim--mobile-fullscreen'
			: ''}"
		class:dialog-scrim--centered={placement === 'center'}
		class:dialog-scrim--sheet={placement === 'sheet'}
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
			class="dialog-panel surface-float relative w-full {sizeClasses[size]} mb-8 rounded-[var(--radius-xl)] {bare
				? 'flex flex-col overflow-hidden'
				: ''} {fill ? 'dialog-panel--fill' : ''} {mobileFullscreen
				? 'dialog-panel--mobile-fullscreen'
				: ''}"
			class:dialog-panel--centered={placement === 'center'}
			class:dialog-panel--sheet={placement === 'sheet'}
			style="box-shadow: var(--shadow-lg);"
			bind:this={dialogEl}
			tabindex="-1"
			transition:panelMotion
		>
			{#if placement === 'sheet'}
				<!-- A grabber says "this rose from the edge" at a glance. It is a picture only:
				     the X, the backdrop and Escape close the sheet. -->
				<div class="dialog-grabber" aria-hidden="true"></div>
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
					<div class="dialog-heading px-5 py-3 border-border-subtle" class:border-b={titleDivider}>
						<h2
							id={titleId}
							class="dialog-title text-lg font-ui font-semibold text-text-primary {titleIcon ? 'flex items-center gap-2.5' : ''}"
							class:text-left={titleAlign === 'left'}
							class:text-center={titleAlign === 'center'}
							class:justify-center={!!titleIcon && titleAlign === 'center'}
							class:pr-8={!!titleIcon && titleAlign === 'left' && dismissible && !hideClose}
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

	.dialog-grabber {
		flex-shrink: 0;
		width: 2.5rem;
		height: 0.25rem;
		margin: 0.5rem auto 0;
		border-radius: 999px;
		background: var(--color-border-raised);
	}

	.dialog-body {
		max-height: var(--dialog-max-h);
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
