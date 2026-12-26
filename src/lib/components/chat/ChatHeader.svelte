<script lang="ts">
	/**
	 * The open chat's header in the touch layout: the chat's drawer, then who the story is
	 * with and what it is played as and on, centred, then Find in chat.
	 *
	 * The title doubles as the Chat Setup trigger, opening that panel as a popup, so the
	 * persona and model are read and changed from the same place. The chat's own actions sit
	 * in the composer's strip (ChatMenu).
	 */
	import Icon from '#lib/components/ui/Icon.svelte';
	import ChatAvatars from '#lib/components/sidebar/ChatAvatars.svelte';
	import ChatSetupChip from './ChatSetupChip.svelte';
	import { portraitViewerStore } from '#lib/stores/portraitViewer.svelte.ts';
	import ChatDrawer from '#lib/components/layout/ChatDrawer.svelte';
	import { toolOpen, toolsNeedLook } from '#lib/components/layout/nav-actions.ts';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { chatCastStore } from '#lib/stores/chatCast.svelte.ts';
	import { findInChat } from './chat-actions.ts';
	import { chatSearch } from '#lib/stores/chatSearch.svelte.ts';

	let chat = $derived(chatStore.activeChat);
	let cast = $derived(chat ? chatCastStore.charactersForChat(chat.id) : []);
	let lead = $derived(cast[0]);
	// A one-character story is named for its character, which is what a reader looks for;
	// a group story keeps its own title, since no one face speaks for it.
	let title = $derived(cast.length === 1 ? cast[0].name : (chat?.title ?? ''));
	let drawerOpen = $state(false);
</script>

{#if chat}
	<header class="chat-header">
		<!-- The drawer: this chat's shortcuts and tools, on the chat itself since the chat
		     leaves the bottom bar out. -->
		<button
			type="button"
			class={['chat-header-btn chat-header-drawer', { 'is-open': drawerOpen || toolOpen() }]}
			onclick={() => (drawerOpen = true)}
			aria-label="Menu"
			title="Menu"
			aria-haspopup="dialog"
			aria-expanded={drawerOpen}
		>
			<Icon name="sidebar" class="w-5 h-5" />
			{#if toolsNeedLook()}<span class="chat-header-dot" aria-hidden="true"></span>{/if}
		</button>

		<!-- The story, centred on the screen. The name is centred on the line under it, and the faces hang beside the name without pushing it off that centre. -->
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
						<ChatAvatars members={cast} size={20} max={2} />
					</button>
				{:else}
					<span class="chat-header-faces"><ChatAvatars members={cast} size={20} max={2} /></span>
				{/if}
			{/if}

			<ChatSetupChip touch>
				{#snippet trigger({ open, toggle, personaName, modelName })}
					<button
						type="button"
						class="chat-header-title chat-header-name"
						onclick={toggle}
						aria-haspopup="dialog"
						aria-expanded={open}
						aria-label={`${title}. Chat Setup: playing as ${personaName} on ${modelName}`}
					>
						{title}
					</button>
					<!-- The same door, under the name: one stop for the keyboard and a screen reader. -->
					<button type="button" class="chat-header-title chat-header-setup" onclick={toggle} tabindex="-1" aria-hidden="true">
						<span class="chat-header-setup-text">as {personaName} · {modelName}</span>
						<Icon name="chevronDown" class="w-3.5 h-3.5 shrink-0" />
					</button>
				{/snippet}
			</ChatSetupChip>
		</div>

		<!-- A second tap closes the bar; the shortcut and /find only ever open it. -->
		<button
			type="button"
			class={['chat-header-btn', { 'is-open': chatSearch.open }]}
			onclick={() => (chatSearch.open ? chatSearch.close() : findInChat())}
			aria-label="Find in chat"
			title="Find in chat"
			aria-pressed={chatSearch.open}
		>
			<!-- Smaller box: the glass fills more of it than its neighbours' glyphs do. -->
			<Icon name="search" class="w-[1.125rem] h-[1.125rem]" />
		</button>

	</header>

	<ChatDrawer open={drawerOpen} onClose={() => (drawerOpen = false)} />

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

	.chat-header-drawer {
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
		display: grid;
		grid-template-columns: minmax(2.25rem, 1fr) minmax(0, auto) minmax(2.25rem, 1fr);
		align-items: center;
		column-gap: 0.4rem;
	}

	.chat-header-faces {
		grid-area: 1 / 1;
		justify-self: end;
		display: flex;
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

	/* A finger's worth of target round a small face. */
	.chat-header-faces-btn::after {
		content: '';
		position: absolute;
		inset: -0.6rem;
	}

	.chat-header-faces-btn:active {
		opacity: 0.7;
	}

	.chat-header-title {
		min-width: 0;
		border-radius: var(--radius-md);
		transition: opacity 120ms ease;
	}

	.chat-header-title:active {
		opacity: 0.7;
	}

	.chat-header-name {
		grid-area: 1 / 2;
		min-height: 1.6rem;
		font-size: 0.95rem;
		font-weight: 600;
		color: var(--color-text-primary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.chat-header-setup {
		grid-area: 2 / 1 / 3 / -1;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.2rem;
		min-height: 1.4rem;
		font-size: 0.75rem;
		color: var(--color-text-secondary);
	}

	.chat-header-setup-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

</style>
