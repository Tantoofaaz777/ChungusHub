<script lang="ts">
	/**
	 * The open chat's header in the touch layout: back to the chat list, who the story is with (the name opens their character),
	 * then "…" (ChatMoreSheet). What the chat runs on is read and changed from the composer.
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import ChatAvatars from '#lib/components/sidebar/ChatAvatars.svelte';
	import { portraitViewerStore } from '#lib/stores/portraitViewer.svelte.ts';
	import { goHome } from '#lib/components/layout/nav-actions.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { chatCastStore } from '#lib/stores/chatCast.svelte.ts';
	import ChatMoreSheet from './ChatMoreSheet.svelte';
	import { toolsNeedLook } from '#lib/components/layout/nav-actions.ts';

	let chat = $derived(chatStore.activeChat);
	let cast = $derived(chat ? chatCastStore.charactersForChat(chat.id) : []);
	let lead = $derived(cast[0]);
	// A one-character story is named for its character, which is what a reader looks for;
	// a group story keeps its own title, since no one face speaks for it.
	let moreOpen = $state(false);
	let detailOpen = $state(false);
	let title = $derived(cast.length === 1 ? cast[0].name : (chat?.title ?? ''));
</script>

{#if chat}
	<header class="chat-header">
		<button type="button" class="chat-header-btn" onclick={() => void goHome()} aria-label="Back to chats" title="Back to chats">
			<Icon name="chevronLeft" class="w-5 h-5" />
		</button>

		<!-- The story, against the arrow: the faces and the name. -->
		<div class="chat-header-story">
			<!-- The faces open the lead's full portrait, as a message's avatar does. -->
			{#if cast.length}
				{#if lead?.imageUrl}
					<button
						type="button"
						class="chat-header-faces chat-header-faces-btn"
						onclick={() => lead?.imageUrl && portraitViewerStore.toggle(lead.imageUrl, lead.name)}
						aria-label={`View ${lead.name}'s portrait`}
						title={`View ${lead.name}'s portrait`}
					>
						<ChatAvatars members={cast} size={40} max={2} />
					</button>
				{:else}
					<span class="chat-header-faces"><ChatAvatars members={cast} size={40} max={2} /></span>
				{/if}
			{/if}

			<button type="button" class="chat-header-name" onclick={() => (detailOpen = true)} aria-haspopup="dialog" title="View character">{title}</button>
		</div>

		<button type="button" class={['chat-header-btn chat-header-more', { 'is-open': moreOpen }]} onclick={() => (moreOpen = true)}
			aria-label="More" title="More" aria-haspopup="dialog" aria-expanded={moreOpen}>
			<Icon name="dotsHorizontal" class="w-5 h-5" strokeWidth={3} />
			{#if toolsNeedLook()}<span class="chat-header-dot" aria-hidden="true"></span>{/if}
		</button>

	</header>

	<ChatMoreSheet bind:detailOpen open={moreOpen} onClose={() => (moreOpen = false)} />

{/if}

<style>
	.chat-header {
		position: relative;
		z-index: 20;
		/* Nothing in the header scrolls: a press that drifts on it is a press, not a pan the
		   browser cancels it for (seen on the phone, on the Chat Setup title). */
		touch-action: none;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 3.5rem;
		padding: 0.25rem;
		border-bottom: 1px solid var(--color-border-subtle);
		background: var(--color-bg-primary);
		font-family: var(--font-ui);
	}

	.chat-header-more {
		position: relative;
	}

	.chat-header-dot {
		position: absolute;
		top: 0.6rem;
		right: 0.6rem;
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 999px;
		background: var(--color-warning);
	}

	.chat-header-btn {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		flex-shrink: 0;
		border-radius: var(--radius-md);
		color: var(--color-text-secondary);
		transition: background-color 140ms ease, color 140ms ease;
	}

	.chat-header-btn:hover,
	.chat-header-btn.is-open {
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}

	.chat-header-story {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}

	.chat-header-faces {
		display: flex;
	}

	/* The same ring a message's portrait wears (MessageAvatar's .avatar-frame). */
	.chat-header-faces :global(.chat-avatar) {
		border: 1px solid color-mix(in srgb, var(--color-border) 92%, transparent);
		box-shadow: var(--shadow-sm);
	}

	.chat-header-faces-btn {
		position: relative;
		padding: 0;
		border: 0;
		border-radius: var(--radius-full);
		background: transparent;
		cursor: pointer;
		transition: opacity 120ms ease;
	}

	.chat-header-faces-btn:active {
		opacity: 0.7;
	}

	.chat-header-name {
		min-width: 0;
		min-height: 2.75rem;
		text-align: left;
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

</style>
