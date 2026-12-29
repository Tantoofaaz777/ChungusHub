<!-- Home as a grid: one portrait card per character that has a chat to resume. -->
<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import { contextPress } from '#lib/actions/contextPress.ts';
	import { imageService } from '#lib/services/imageService.ts';
	import { portraitFocusAim } from '#lib/utils/portrait-focus.ts';
	import type { ChatCastMember } from '#lib/stores/chatCast.svelte.ts';
	import type { CharacterChats } from '#lib/utils/chat-browser.ts';
	import { fromAction } from 'svelte/attachments';

	interface Props {
		groups: CharacterChats<ChatCastMember>[];
		onOpen: (group: CharacterChats<ChatCastMember>) => void;
		/** A held card with one chat is that chat, and takes the chat's own menu. */
		onChatMenu: (chatId: string, anchor: DOMRect) => void;
	}

	let { groups, onOpen, onChatMenu }: Props = $props();
</script>

<div class="home-grid">
	{#each groups as group (group.member?.libraryEntryId ?? '')}
		{const name = $derived(group.member ? group.member.name || 'Unnamed Character' : 'No character')}
		{const url = $derived(imageService.thumbnailUrl(group.member?.imageUrl ?? undefined))}
		{const single = $derived(group.chats.length === 1 ? group.chats[0] : null)}
		<button
			type="button"
			class="home-card group"
			aria-label={single ? name : `${name}, ${group.chats.length} chats`}
			aria-haspopup={single ? 'menu' : 'dialog'}
			{@attach fromAction(contextPress, () => single ? (anchor: DOMRect) => onChatMenu(single.id, anchor) : null)}
			onclick={() => onOpen(group)}
		>
			{#if url}
				<img class="browse-card-portrait home-card-portrait" src={url} alt="" loading="lazy" style={portraitFocusAim(group.member?.portraitFocus)} />
			{:else}
				<span class="home-card-empty"><Icon name="user" class="w-10 h-10" strokeWidth={1} /></span>
			{/if}
			<span class="home-card-shade" aria-hidden="true"></span>
			{#if group.chats.some((chat) => chat.isFavorite)}
				<span class="home-card-badge home-card-heart" aria-hidden="true"><Icon name="heart" class="w-3 h-3 fill-current" /></span>
			{/if}
			{#if !single}
				<span class="home-card-badge home-card-count" aria-hidden="true">{group.chats.length}</span>
			{/if}
			<span class="home-card-name">{name}</span>
		</button>
	{/each}
</div>

<style>
	.home-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.55rem;
	}

	.home-card {
		position: relative;
		display: block;
		width: 100%;
		aspect-ratio: 3 / 4;
		padding: 0;
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-bg-tertiary);
		cursor: pointer;
		user-select: none;
		-webkit-touch-callout: none;
		transition: border-color 150ms ease, box-shadow 150ms ease;
	}

	.home-card:hover {
		border-color: var(--color-accent);
		box-shadow: var(--shadow-md);
	}

	.home-card:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.home-card-portrait {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.home-card-empty {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		color: var(--color-text-muted);
	}

	/* The fade keeps the name legible over the portrait. */
	.home-card-shade {
		position: absolute;
		inset: auto 0 0;
		height: 55%;
		background: linear-gradient(to top, rgb(0 0 0 / 0.95), rgb(0 0 0 / 0.55), transparent);
		pointer-events: none;
	}

	.home-card-name {
		position: absolute;
		inset: auto 0 0;
		padding: 0.55rem 0.5rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: left;
		font-family: var(--font-ui);
		font-size: 0.8125rem;
		font-weight: 600;
		color: white;
		text-shadow: 0 1px 4px rgb(0 0 0 / 0.85), 0 0 2px rgb(0 0 0 / 0.5);
	}

	.home-card-badge {
		position: absolute;
		top: 0.4rem;
		display: grid;
		place-items: center;
		min-width: 1.5rem;
		height: 1.5rem;
		padding: 0 0.35rem;
		border-radius: var(--radius-full);
		background: rgb(0 0 0 / 0.65);
		font-family: var(--font-ui);
		font-size: 0.75rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		color: white;
	}

	.home-card-count {
		right: 0.4rem;
	}

	.home-card-heart {
		left: 0.4rem;
		color: var(--color-error);
	}

	@media (min-width: 561px) {
		.home-grid {
			grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
		}
	}
</style>
