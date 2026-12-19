<script lang="ts">
 import Dialog from '#lib/components/ui/Dialog.svelte';
 import Button from '#lib/components/ui/Button.svelte';
 import Icon from '#lib/components/ui/Icon.svelte';
 import GenerationProgress from '#lib/components/ui/GenerationProgress.svelte';
 import ExpandableTextarea from '#lib/components/ui/ExpandableTextarea.svelte';
 import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
 import { memoryLabel } from '../../../../shared/memory-scenes';
 import { uiStore } from '#lib/stores/ui.svelte.ts';
 import { chatStore } from '#lib/stores/chat.svelte.ts';
 import { resolvePromptTarget } from '#lib/utils/chat-setup.ts';
 import { countMessages } from '#lib/tokenizer/index.ts';
 import { tokenEstimate } from '#lib/tokenizer/reactive.svelte.ts';
 import { liveTokenCount } from '#lib/utils/live-token-count.svelte.ts';
 let draft = $derived(memoryStore.draft);
 const contentId = $props.id();
 const model = $derived(resolvePromptTarget(chatStore.activeChat).model);
 // Read only source text/model, so typing a title or content and stream progress do not recount it.
 const sources = $derived(memoryStore.draftSourceMessages?.map(message => ({ content: message.content })) ?? null);
 const sourceTokens = $derived(sources === null ? null : tokenEstimate(() => countMessages(sources, model)));
 const reasoning = liveTokenCount({
  text: () => memoryStore.generation?.reasoning ?? '',
  enabled: () => draft?.phase === 'generating' && !!memoryStore.generation?.reasoning,
  streaming: () => true, identity: () => memoryStore.generation?.id, model: () => memoryStore.generation?.model
 });
 const response = liveTokenCount({
  text: () => memoryStore.generation?.response ?? '',
  enabled: () => draft?.phase === 'generating' && !!memoryStore.generation?.response,
  streaming: () => true, identity: () => memoryStore.generation?.id, model: () => memoryStore.generation?.model
 });
 function reselect() {
  memoryStore.reselectDraft();
  if (memoryStore.compaction) uiStore.openOverlay('memory'); else uiStore.closeOverlay();
 }
</script>
<Dialog open={draft !== null} onClose={() => { if (!memoryStore.saving) memoryStore.cancelDraft(); }} title={draft ? memoryLabel(draft.level) : 'Memory'} size="xl" titleAlign="left" placement="center" dismissible={!memoryStore.saving}>
 {#if draft}
  {const currentDraft = $derived(draft)}
  <div class="scene-draft">
   <label>Title<input class="input-base px-3 py-2 text-text-primary" bind:value={draft.title} maxlength="200" disabled={memoryStore.saving || draft.phase === 'generating'} /></label>
   <p>{draft.source.length} {draft.source.length === 1 ? 'message' : 'messages'} · <span class="source-tokens" title={`Estimated original message text tokens, before summarizing${model ? ` · ${model}` : ''}. Excludes reasoning and prompt instructions.`}>{sources === null ? '-' : sourceTokens === null ? '…' : `~${sourceTokens.toLocaleString()}`} tokens</span>{#if draft.level !== 'chapter'} · {draft.children.length} {draft.level === 'arc' ? 'chapters' : 'arcs'}{/if}</p>
   {#if draft.phase === 'generating'}<div class="scene-progress"><GenerationProgress label={`Generating ${draft.level}`} progress={{ reasoning: memoryStore.generation?.reasoning ? reasoning.value : null, response: memoryStore.generation?.response ? response.value : null }} /></div>{/if}
   <div class="scene-content">
    <label for={contentId}>Content</label>
    <ExpandableTextarea id={contentId} value={currentDraft.content} onValueChange={(value) => { currentDraft.content = value; }}
     dialogTitle={`${memoryLabel(currentDraft.level)} content`} macroScope="none" rows={10}
     disabled={memoryStore.saving || currentDraft.phase === 'generating'}
     class="input-base px-3 py-2 text-text-primary scene-content-input"
     placeholder={`Review the generated ${currentDraft.level} or write your own.`} />
   </div>
   {#if draft.error}<p class="scene-error" role="alert">{draft.error}</p>{/if}
   <div class="scene-draft-actions">
    <Button variant="ghost" size="sm" onclick={reselect} disabled={memoryStore.saving || draft.phase === 'generating'}>{draft.level === 'chapter' ? 'Reselect range' : 'Reselect sources'}</Button>
    <Button variant="secondary" size="sm" onclick={() => memoryStore.generateDraft()} disabled={memoryStore.saving || draft.phase === 'generating'}><Icon name="refresh" class="w-4 h-4" />{draft.content ? 'Regenerate' : 'Generate'}</Button>
    <Button variant="ghost" size="sm" onclick={() => memoryStore.cancelDraft()} disabled={memoryStore.saving}>Cancel</Button>
    <Button size="sm" onclick={() => memoryStore.saveDraft()} disabled={memoryStore.saving || draft.phase === 'generating' || !draft.content.trim() || !draft.title.trim()}>{memoryStore.saving ? 'Saving…' : `Save ${draft.level}`}</Button>
   </div>
  </div>
 {/if}
</Dialog>
<style>
 .scene-draft { font-family:var(--font-ui); display:flex; flex-direction:column; gap:.8rem; }
 label { display:flex; flex-direction:column; gap:.4rem; font-size:.85rem; font-weight:600; }
 input, .scene-content :global(.scene-content-input) { width:100%; font-weight:400; line-height:1.5; outline:none; }
 .scene-content { display:flex; flex-direction:column; gap:.4rem; }
 .scene-content :global(.scene-content-input) { min-height:10rem; max-height:45dvh; overflow-y:auto!important; font-size:1rem; }
 p { color:var(--color-text-muted); font-size:.75rem; }
 .scene-error { color:var(--color-error); }
 .source-tokens { font-variant-numeric:tabular-nums; }
 .scene-progress { font-size:.85rem; color:var(--color-accent); }
 .scene-draft-actions { display:flex; justify-content:flex-end; gap:.4rem; flex-wrap:wrap; }
</style>
