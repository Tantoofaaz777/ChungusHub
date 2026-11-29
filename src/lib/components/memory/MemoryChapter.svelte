<script lang="ts">
	import Icon from '#lib/components/ui/Icon.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import SavedSummaryCard from '#lib/components/ui/SavedSummaryCard.svelte';
	import { chapterTitle, sceneLevel, type MemoryScene, type ResolvedScene } from '../../../../shared/memory-scenes';

	let { item, model, busy, onGoTo, onEdit, onRemove }: {
		item: ResolvedScene;
		model: string;
		busy: boolean;
		onGoTo?: () => void;
		onEdit: (chapter: MemoryScene) => void;
		onRemove: (chapter: MemoryScene) => void;
	} = $props();
	const title = $derived(chapterTitle(item.scene.title));
	const level = $derived(sceneLevel(item.scene));
	const sourceRange = $derived(item.start < 0 ? '' : `#${item.start + 1}${item.start === item.end ? '' : `-${item.end + 1}`}`);
	const statusLabels: Record<ResolvedScene['status'], string> = {
		active: 'In prompt', review: 'Needs review', covered: 'Compacted',
		'other-version': 'Other response version', 'other-branch': 'Outside this conversation'
	};
	const sourceKind = $derived(level === 'chapter' ? undefined : `${item.scene.children?.length ?? 0} ${level === 'arc' ? 'chapters' : 'arcs'}`);
</script>

<SavedSummaryCard {title} kind={level} {model} content={item.scene.content} messages={item.scene.source.length} {sourceKind} {sourceRange}
	status={statusLabels[item.status]} warning={item.status === 'review'} reason={item.reason}>
	{#snippet actions()}
		<Button variant="ghost" size="sm" class="mr-auto" onclick={onGoTo} disabled={!onGoTo}
			aria-label={`Go to the last message for ${title}`} title={onGoTo ? undefined : 'The saved version of the last source message is unavailable in this conversation.'}>Go to</Button>
		<Button variant="ghost" size="sm" disabled={busy} onclick={() => onEdit(item.scene)}>Review / edit</Button>
		<Button variant="ghost" size="sm" disabled={busy} onclick={() => onRemove(item.scene)} aria-label={`Remove ${level}: ${title}`}><Icon name="trash" class="w-4 h-4" /></Button>
	{/snippet}
</SavedSummaryCard>
