<script lang="ts">
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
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
	let portrait = $derived(imageService.imageUrl(entry.identity.imageUrl));
	let tags = $derived(entry.identity.tags ?? []);

	// Sections that start expanded; every other one starts collapsed.
	const OPEN_BY_DEFAULT = new Set(['description', 'scenario']);

	const SECTION_ICONS: Record<string, IconName> = {
		description: 'document',
		personality: 'mask',
		scenario: 'mapPin',
		exampleDialogue: 'annotation',
		firstMessage: 'chat',
		systemPrompt: 'settings',
		postHistoryInstructions: 'clock',
		characterVersion: 'tag',
		creator: 'user',
		creatorNotes: 'feather'
	};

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
		<div class="detail-scroll panel-scroll">
			<!-- The portrait as a cover that scrolls away with the sheet. -->
			<header class={['detail-head', { 'detail-cover': portrait }]}>
				{#if portrait}
					<img src={portrait} alt={name} style={portraitFocusAim(entry.identity.portraitFocus)} />
				{/if}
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

			<div class="detail-body">
				{#if sections.length}
					{#each sections as section (section.key)}
						<details class="detail-section" open={OPEN_BY_DEFAULT.has(section.key)}>
							<summary>
								<Icon name="chevronDown" class="detail-chevron w-3.5 h-3.5" />
								<!-- Alternate greetings are the only keys outside the map. -->
								<Icon name={SECTION_ICONS[section.key] ?? 'chat'} class="w-4 h-4 shrink-0" />
								<h3>{section.label}</h3>
								<span class="detail-rule" aria-hidden="true"></span>
							</summary>
							<p>{section.text}</p>
						</details>
					{/each}
				{:else}
					<p class="detail-empty">This character has nothing written yet.</p>
				{/if}
			</div>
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
		padding: 1rem 3rem 0 1.25rem;
	}
	.detail-cover {
		position: relative;
		display: flex;
		align-items: flex-end;
		aspect-ratio: 1;
		width: 100%;
		max-height: 26rem;
		padding: 0 1.25rem;
	}
	.detail-cover img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		/* Faces sit high in a portrait. A framing the reader set wins, being inline. */
		object-position: 50% 20%;
		/* Fading the picture itself blends into any theme's panel colour. */
		mask-image: linear-gradient(#000 55%, transparent);
	}
	.detail-cover .detail-id {
		position: relative;
		text-shadow: 0 0 0.5rem var(--color-bg-primary);
	}
	/* The close button is the Dialog's own; over a picture it needs a backing. */
	:global(.dialog-panel:has(.detail-cover) > button[aria-label='Close dialog']) {
		border-radius: 50%;
		background: color-mix(in srgb, var(--color-bg-primary) 70%, transparent);
		color: var(--color-text-primary);
	}
	.detail-id {
		min-width: 0;
	}
	.detail-name {
		font-size: 1.5rem;
		font-weight: 700;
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
	}
	.detail-body {
		padding: 0 1.25rem 1rem;
	}
	/* The same section header as the Threads panel: chevron, icon, label, rule. */
	.detail-section {
		margin: 1.25rem 0;
	}
	.detail-section summary {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.125rem 0;
		cursor: pointer;
		list-style: none;
		color: var(--color-accent);
	}
	.detail-section summary::-webkit-details-marker {
		display: none;
	}
	.detail-section summary :global(.detail-chevron) {
		flex-shrink: 0;
		transform: rotate(-90deg);
		transition: transform 150ms ease;
	}
	.detail-section[open] summary :global(.detail-chevron) {
		transform: rotate(0);
	}
	.detail-section[open] summary {
		margin-bottom: 0.8rem;
	}
	.detail-section h3 {
		min-width: 0;
		font-size: 0.75rem;
		font-weight: 600;
		letter-spacing: 0.025em;
		text-transform: uppercase;
	}
	.detail-rule {
		flex: 1;
		min-width: 0.5rem;
		margin-left: 0.25rem;
		border-top: 1px solid color-mix(in srgb, var(--color-border-subtle) 70%, transparent);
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
