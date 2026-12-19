<script lang="ts">
	/**
	 * Lorebook rows use the same circular thumbnail and spacing as the Library list.
	 * Books without a cover show the book icon in that frame.
	 *
	 * The meta line answers the two questions a shelf is scanned for: how big the book is,
	 * and whether anything carries it. It deliberately does NOT price the book in tokens:
	 * that is a BPE pass per book, so an archive would pay for every row on every keystroke,
	 * and the figure belongs on the page where one book is decided about anyway.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import LibraryEntryMenu from '#lib/components/library/LibraryEntryMenu.svelte';
	import { contextPress } from '#lib/actions/contextPress.ts';
	import LorebookGlobalBadge from './LorebookGlobalBadge.svelte';
	import { imageService } from '#lib/services/imageService.ts';
	import { portraitFocusStyle } from '#lib/utils/portrait-focus.ts';
	import type { Lorebook } from '#lib/lorebook/types.ts';
	import { fromAction } from 'svelte/attachments';

	interface Props {
		book: Lorebook;
		/** Characters and personas carrying this book. Zero means it never reaches a prompt. */
		links: number;
		/** Bulk-selection mode: a press toggles selection instead of opening the book. */
		selectionMode?: boolean;
		selected?: boolean;
		onToggleSelect?: (id: string) => void;
		/** Show the cover beside the row's text. */
		showCover?: boolean;
		onOpen: (id: string) => void;
		onExport: (id: string) => void;
		onDuplicate: (id: string) => void;
		onDelete: (id: string) => void;
	}

	let {
		book,
		links,
		selectionMode = false,
		selected = false,
		onToggleSelect,
		showCover = true,
		onOpen,
		onExport,
		onDuplicate,
		onDelete
	}: Props = $props();

	let cover = $derived(imageService.thumbnailUrl(book.cover));
	let count = $derived(book.entries.length);
	let size = $derived(count === 0 ? 'Empty' : `${count} ${count === 1 ? 'entry' : 'entries'}`);

	function press() {
		if (selectionMode) onToggleSelect?.(book.id);
		else onOpen(book.id);
	}

	// Right click, long press or the Menu key. Off while selecting: the row's job is the checkbox.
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
	class="group select-none [-webkit-touch-callout:none] flex items-center gap-3 {showCover ? 'px-2' : 'px-4'} py-3 rounded-[var(--radius-md)] cursor-pointer transition-colors {selected
		? 'bg-accent/10 hover:bg-accent/15'
		: 'hover:bg-bg-tertiary/55'}"
>
	<!-- When covers are hidden, the selection indicator occupies its own space. -->
	{#if showCover}
		<div
			class="relative size-[48px] shrink-0 self-start grid place-items-center rounded-full bg-bg-tertiary text-text-muted overflow-hidden"
		>
			{#if cover}
				<img
					src={cover}
					alt=""
					class="w-full h-full object-cover"
					style={portraitFocusStyle(book.coverFocus)}
					loading="lazy"
				/>
			{:else}
				<Icon name="bookOpen" class="w-7 h-7" strokeWidth={1} />
			{/if}
			{#if selectionMode}
				<!-- Selection checkbox; the whole row toggles, this is just the indicator. -->
				<div class="absolute inset-0 grid place-items-center bg-black/35">
					<div
						class="w-6 h-6 rounded-[var(--radius-md)] flex items-center justify-center border-2 transition-colors
							   {selected
							? 'bg-accent border-accent text-white'
							: 'bg-black/40 border-white/80 text-transparent'}"
					>
						<Icon name="check" class="w-4 h-4" />
					</div>
				</div>
			{/if}
		</div>
	{:else if selectionMode}
		<div
			class="shrink-0 w-5 h-5 rounded-[var(--radius-sm)] flex items-center justify-center border-2 transition-colors
				   {selected
				? 'bg-accent border-accent text-white'
				: 'bg-bg-tertiary border-text-muted text-transparent'}"
		>
			<Icon name="check" class="w-3.5 h-3.5" />
		</div>
	{/if}

	<!-- Held to the 48px cover's height, so the name starts at the same place in every row: centred, it would
	     sink down the row and the list would have no line to be scanned by. -->
	<div class="min-w-0 flex-1 min-h-12 pt-1">
		<span class="flex items-center gap-1.5 min-w-0">
			<span
				class="font-ui text-sm truncate {book.name
					? 'font-medium text-text-primary'
					: 'italic text-text-muted'}"
			>
				{book.name || 'Untitled lorebook'}
			</span>
			{#if book.global}
				<LorebookGlobalBadge />
			{/if}
		</span>
		<!-- Not linked is held back behind the badge: a book the badge says is in every chat
		     must not also read as one nothing uses. The link count still shows, since a global
		     book a card ALSO links is a fact neither line says on its own. -->
		<p class="mt-1 font-ui text-xs text-text-muted truncate">
			{size}
			{#if links > 0}
				<span class="opacity-60"> · </span>{links} linked
			{:else if !book.global}
				<span class="opacity-60"> · </span><span class="italic">Not linked</span>
			{/if}
		</p>
	</div>

</div>

<!-- Portaled to <body> by the menu itself. -->
<LibraryEntryMenu
	anchor={menuAnchor}
	onClose={() => (menuAnchor = null)}
	onDuplicate={() => onDuplicate(book.id)}
	onExport={() => onExport(book.id)}
	exportLabel="Export World Info"
	onDelete={() => onDelete(book.id)}
/>
