<script lang="ts">
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Icon from '#lib/components/ui/Icon.svelte';
	import { imageService } from '#lib/services/imageService.ts';
	import { portraitFocusAim } from '#lib/utils/portrait-focus.ts';
	import { PERMANENT_TRAITS, type LibraryEntry } from '#lib/types/library.ts';

	// Read-only sheet a tap on a character card opens: every filled section, nothing
	// editable. The three exits (new chat, edit, delete) are handled by the library view,
	// which already owns the editor, the New chat flow and the delete confirmation.
	interface Props {
		entry: LibraryEntry;
		onClose: () => void;
		onNewChat: (id: string) => void;
		onEdit: (id: string) => void;
		// Omitted where deleting makes no sense (e.g. opened from inside a chat).
		onDelete?: (id: string) => void;
	}

	let { entry, onClose, onNewChat, onEdit, onDelete }: Props = $props();

	let name = $derived(entry.identity.name || 'Unnamed Character');
	let portrait = $derived(imageService.thumbnailUrl(entry.identity.imageUrl));
	let tags = $derived(entry.identity.tags ?? []);

	// Permanent fields in the editor's own order, under the user's custom labels, skipping
	// anything blank. Opening messages come last, after the first message they extend.
	let sections = $derived.by(() => {
		const list: { key: string; label: string; text: string }[] = [];
		for (const def of PERMANENT_TRAITS.character) {
			const text = (entry.data.traits[def.key] ?? '').trim();
			if (!text) continue;
			list.push({ key: def.key, label: entry.data.traitLabels?.[def.key]?.trim() || def.label, text });
			if (def.key === 'firstMessage') {
				(entry.data.alternateGreetings ?? []).forEach((greeting, i) => {
					if (greeting.trim()) list.push({ key: `greeting-${i}`, label: `Alternate greeting ${i + 1}`, text: greeting.trim() });
				});
			}
		}
		// A character with alternate greetings but no first message still shows them.
		if (!list.some((s) => s.key === 'firstMessage')) {
			(entry.data.alternateGreetings ?? []).forEach((greeting, i) => {
				if (greeting.trim()) list.push({ key: `greeting-${i}`, label: `Alternate greeting ${i + 1}`, text: greeting.trim() });
			});
		}
		return list;
	});
</script>

<Dialog open {onClose} size="xl" bare mobileFullscreen>
	<div class="detail">
		<header class="detail-head">
			<div class="detail-portrait">
				{#if portrait}
					<img src={portrait} alt={name} style={portraitFocusAim(entry.identity.portraitFocus)} />
				{:else}
					<Icon name="user" class="w-10 h-10 text-text-muted" strokeWidth={1} />
				{/if}
			</div>
			<div class="detail-id">
				<h2 class="detail-name">{name}</h2>
				{#if entry.identity.alias?.trim()}
					<p class="detail-alias">{entry.identity.alias.trim()}</p>
				{/if}
				{#if tags.length}
					<div class="detail-tags">
						{#each tags as tag (tag)}<span>{tag}</span>{/each}
					</div>
				{/if}
			</div>
		</header>

		<div class="detail-scroll panel-scroll">
			{#if sections.length}
				{#each sections as section (section.key)}
					<section class="detail-section">
						<h3>{section.label}</h3>
						<p>{section.text}</p>
					</section>
				{/each}
			{:else}
				<p class="detail-empty">This character has nothing written yet.</p>
			{/if}
		</div>

		<footer class="detail-foot">
			{#if onDelete}
				<Button variant="danger" size="sm" onclick={() => onDelete(entry.id)}>
					<Icon name="trash" class="w-4 h-4" />
					Delete
				</Button>
			{/if}
			<span class="detail-spacer"></span>
			<Button variant="secondary" size="sm" onclick={() => onEdit(entry.id)}>
				<Icon name="pencil" class="w-4 h-4" />
				Edit
			</Button>
			<Button variant="primary" size="sm" onclick={() => onNewChat(entry.id)}>
				<Icon name="chat" class="w-4 h-4" />
				New chat
			</Button>
		</footer>
	</div>
</Dialog>

<style>
	.detail {
		font-family: var(--font-ui);
		display: flex;
		flex-direction: column;
		min-height: 0;
		flex: 1;
	}
	.detail-head {
		display: flex;
		gap: 1rem;
		align-items: center;
		padding: 1rem 3rem 1rem 1.25rem;
		border-bottom: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}
	.detail-portrait {
		width: 4.5rem;
		aspect-ratio: 3 / 4;
		flex-shrink: 0;
		border-radius: var(--radius-md);
		overflow: hidden;
		background: var(--color-bg-tertiary);
		display: grid;
		place-items: center;
	}
	.detail-portrait img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.detail-id {
		min-width: 0;
	}
	.detail-name {
		font-size: 1.25rem;
		font-weight: 600;
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}
	.detail-alias {
		font-size: 0.8125rem;
		color: var(--color-text-tertiary);
	}
	.detail-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-top: 0.5rem;
	}
	.detail-tags span {
		padding: 0.125rem 0.375rem;
		font-size: 0.6875rem;
		border-radius: var(--radius-sm);
		background: var(--color-bg-tertiary);
		color: var(--color-text-secondary);
	}
	.detail-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 0.5rem 1.25rem 1rem;
	}
	.detail-section {
		padding: 1rem 0;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.detail-section:last-child {
		border-bottom: 0;
	}
	.detail-section h3 {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.8125rem;
		font-weight: 700;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--color-accent);
		margin-bottom: 0.5rem;
	}
	.detail-section h3::before {
		content: '';
		width: 0.1875rem;
		height: 1em;
		border-radius: 999px;
		background: var(--color-accent);
	}
	.detail-section p {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 0.875rem;
		line-height: 1.55;
		color: var(--color-text-primary);
	}
	.detail-empty {
		padding: 2rem 0;
		text-align: center;
		color: var(--color-text-tertiary);
	}
	.detail-foot {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.75rem 1.25rem;
		border-top: 1px solid var(--color-border-subtle);
		flex-shrink: 0;
	}
	.detail-spacer {
		flex: 1;
	}

</style>
