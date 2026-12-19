<script lang="ts">
	/**
	 * A compact grid tile with the book's name over the cover.
	 * List rows show entry and link counts.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import LibraryEntryMenu from '#lib/components/library/LibraryEntryMenu.svelte';
	import { contextPress } from '#lib/actions/contextPress.ts';
	import LorebookGlobalBadge from './LorebookGlobalBadge.svelte';
	import { imageService } from '#lib/services/imageService.ts';
	import { portraitFocusAim } from '#lib/utils/portrait-focus.ts';
	import type { Lorebook } from '#lib/lorebook/types.ts';
	import { fromAction } from 'svelte/attachments';

	interface Props {
		book: Lorebook;
		selectionMode?: boolean;
		selected?: boolean;
		onToggleSelect?: (id: string) => void;
		onOpen: (id: string) => void;
		onExport: (id: string) => void;
		onDuplicate: (id: string) => void;
		onDelete: (id: string) => void;
	}

	let {
		book,
		selectionMode = false,
		selected = false,
		onToggleSelect,
		onOpen,
		onExport,
		onDuplicate,
		onDelete
	}: Props = $props();

	let cover = $derived(imageService.thumbnailUrl(book.cover));
	let name = $derived(book.name || 'Untitled lorebook');

	function press() {
		if (selectionMode) onToggleSelect?.(book.id);
		else onOpen(book.id);
	}

	// Right click, long press or the Menu key. Off while selecting: the card's job is the checkbox.
	let menuAnchor = $state.raw<DOMRect | null>(null);
</script>

<div
	role="button"
	tabindex="0"
	onclick={press}
	onkeydown={(e) => e.key === 'Enter' && e.target === e.currentTarget && press()}
	aria-pressed={selectionMode ? selected : undefined}
	aria-haspopup={selectionMode ? undefined : 'menu'}
	{@attach fromAction(contextPress, () => selectionMode ? null : (anchor) => (menuAnchor = anchor))}
	class="group relative select-none [-webkit-touch-callout:none] flex flex-col bg-bg-secondary border rounded-[var(--radius-lg)] overflow-hidden hover:-translate-y-0.5 hover:shadow-md transition-[border-color,box-shadow,transform] duration-[160ms] ease-out text-left w-full cursor-pointer {selected
		? '!border-accent ring-2 ring-accent ring-inset'
		: 'border-border-subtle hover:border-accent'}"
>
	<div class="relative w-full aspect-[3/4] bg-bg-tertiary overflow-hidden">
		{#if selectionMode}
			<!-- Selection checkbox; the whole card toggles, this is just the indicator. -->
			<div
				class="absolute top-2 left-2 z-10 w-6 h-6 rounded-[var(--radius-md)] flex items-center justify-center border-2 transition-colors
					   {selected ? 'bg-accent border-accent text-white' : 'bg-black/55 border-white/70 text-transparent'}"
			>
				<Icon name="check" class="w-4 h-4" />
			</div>
		{/if}

		{#if cover}
			<img
				src={cover}
				alt={name}
				class="browse-card-portrait w-full h-full object-cover"
				style={portraitFocusAim(book.coverFocus)}
				loading="lazy"
			/>
		{:else}
			<div class="lbc-plate w-full h-full grid place-items-center">
				<Icon name="bookOpen" class="w-10 h-10" strokeWidth={1} />
			</div>
		{/if}

		<!-- The fade keeps the name legible over the cover. -->
		<div class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/95 via-black/55 to-transparent pointer-events-none"></div>

		<div class="absolute inset-x-0 bottom-0 px-2.5 py-2.5 flex flex-col items-start gap-1">
			<span
				class="w-full min-w-0 font-ui text-[13px] truncate {book.name
					? 'font-semibold text-white'
					: 'italic text-white/70'}"
				style="text-shadow: 0 1px 4px rgb(0 0 0 / 0.85), 0 0 2px rgb(0 0 0 / 0.5);"
			>
				{name}
			</span>
			{#if book.global}
				<LorebookGlobalBadge />
			{/if}
		</div>
	</div>
</div>

<!-- Portaled to <body> by the menu itself, so the card's overflow and hover transform can't clip it. -->
<LibraryEntryMenu
	anchor={menuAnchor}
	onClose={() => (menuAnchor = null)}
	onDuplicate={() => onDuplicate(book.id)}
	onExport={() => onExport(book.id)}
	exportLabel="Export World Info"
	onDelete={() => onDelete(book.id)}
/>

<style>
	/* The open book's own cover plate, so a book with no picture wears the same empty frame
	   wherever it is drawn. */
	.lbc-plate {
		background:
			linear-gradient(
				160deg,
				color-mix(in srgb, var(--color-accent) 12%, transparent),
				transparent 62%
			),
			var(--color-bg-tertiary);
		color: color-mix(in srgb, var(--color-text-muted) 60%, transparent);
	}
</style>
