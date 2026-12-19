<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import LibraryEntryMenu from './LibraryEntryMenu.svelte';
	import { contextPress } from '#lib/actions/contextPress.ts';
	import TagList from './TagList.svelte';
	import { imageService } from '#lib/services/imageService.ts';
	import { portraitFocusAim } from '#lib/utils/portrait-focus.ts';
	import type { LibraryEntry } from '#lib/types/library.ts';
	import { fromAction } from 'svelte/attachments';

	interface Props {
		entry: LibraryEntry;
		showTags?: boolean;
		/** Bulk-selection mode: a click toggles selection instead of opening the entry. */
		selectionMode?: boolean;
		selected?: boolean;
		onToggleSelect?: (id: string) => void;
		onSelect: (id: string) => void;
		onEdit?: (id: string) => void;
		onDuplicate: (id: string) => void;
		onDelete: (id: string) => void;
		/** Set while this entry cannot be deleted (the last persona): the ⋮ menu's Delete
		 *  stays put and goes inert, wearing this sentence. */
		deleteBlockedReason?: string;
		onToggleFavorite: (id: string) => void;
		/** Present on characters only: adds the export item to the ⋮ menu. */
		onExport?: (id: string) => void;
		/** Opens the conversion dialog from the ⋮ menu: a persona made from this character, or the reverse. */
		onConvert?: (id: string) => void;
	}

	let {
		entry,
		showTags = false,
		selectionMode = false,
		selected = false,
		onToggleSelect,
		onSelect,
		onEdit,
		onDuplicate,
		onDelete,
		deleteBlockedReason,
		onToggleFavorite,
		onExport,
		onConvert
	}: Props = $props();

	let resolvedImageUrl = $derived(imageService.thumbnailUrl(entry.identity.imageUrl));

	function getName(): string {
		return entry.identity.name || (entry.type === 'character' ? 'Unnamed Character' : 'Unnamed Persona');
	}

	function handleCardClick() {
		if (selectionMode) onToggleSelect?.(entry.id);
		else onSelect(entry.id);
	}

	// Right click, long press or the Menu key. Off while selecting: the card's job is the checkbox.
	let menuAnchor = $state.raw<DOMRect | null>(null);
</script>

<div
	role="button"
	tabindex="0"
	onclick={handleCardClick}
	onkeydown={(e) => e.key === 'Enter' && e.target === e.currentTarget && handleCardClick()}
	aria-pressed={selectionMode ? selected : undefined}
	aria-haspopup={selectionMode ? undefined : 'menu'}
	{@attach fromAction(contextPress, () => selectionMode ? null : (anchor) => (menuAnchor = anchor))}
	class="group relative select-none [-webkit-touch-callout:none] flex flex-col bg-bg-secondary border rounded-[var(--radius-lg)] overflow-hidden hover:-translate-y-0.5 hover:shadow-md transition-[border-color,box-shadow,transform] duration-[160ms] ease-out text-left w-full cursor-pointer {selected ? '!border-accent ring-2 ring-accent ring-inset' : 'border-border-subtle hover:border-accent'}"
>
	<!-- Image Section -->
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
		{#if resolvedImageUrl}
			<img
				src={resolvedImageUrl}
				alt={getName()}
				loading="lazy"
				class="browse-card-portrait w-full h-full object-cover"
				style={portraitFocusAim(entry.identity.portraitFocus)}
			/>
		{:else}
			<div class="w-full h-full flex items-center justify-center text-text-muted">
				<Icon name="user" class="w-12 h-12" strokeWidth={1} />
			</div>
		{/if}

		<!-- The fade keeps the name legible over the portrait. -->
		<div class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/95 via-black/55 to-transparent pointer-events-none"></div>

		{#if !selectionMode}
			<!-- Read-only favorited indicator; the toggle now lives in the ⋮ menu -->
			{#if entry.isFavorite}
				<div class="absolute top-2 left-2 w-7 h-7 rounded-[var(--radius-md)] flex items-center justify-center bg-black/55 text-error pointer-events-none">
					<Icon name="heart" class="w-3.5 h-3.5 fill-current" />
				</div>
			{/if}
		{/if}

		<!-- Compact identity over the portrait, sized for the dense grid. -->
		<div class="absolute inset-x-0 bottom-0 px-2.5 py-2.5 flex flex-col items-start gap-1">
			<span class="w-full min-w-0 font-ui font-semibold text-[13px] text-white truncate" style="text-shadow: 0 1px 4px rgb(0 0 0 / 0.85), 0 0 2px rgb(0 0 0 / 0.5);">{getName()}</span>
			{#if showTags && entry.identity.tags?.length}
				<TagList tags={entry.identity.tags} tone="overlay" class="w-full pt-0.5" />
			{/if}
		</div>
	</div>
</div>

<!-- Portaled to <body> by the menu itself, so the card's overflow and hover transform can't clip it. -->
<LibraryEntryMenu
	anchor={menuAnchor}
	onClose={() => (menuAnchor = null)}
	onEdit={onEdit ? () => onEdit(entry.id) : undefined}
	isFavorite={entry.isFavorite}
	onToggleFavorite={() => onToggleFavorite(entry.id)}
	onDuplicate={() => onDuplicate(entry.id)}
	onDelete={() => onDelete(entry.id)}
	{deleteBlockedReason}
	onExport={onExport ? () => onExport(entry.id) : undefined}
	entryType={entry.type}
	onConvert={onConvert ? () => onConvert(entry.id) : undefined}
/>
