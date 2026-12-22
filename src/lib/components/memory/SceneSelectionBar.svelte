<script lang="ts">
 import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
 import Button from '#lib/components/ui/Button.svelte';
 import { countTokens } from '#lib/tokenizer/index.ts';
 import { tokenEstimate } from '#lib/tokenizer/reactive.svelte.ts';
 let count = $derived(memoryStore.selectedMessages.length);
 // What the chapter would read: the range's text, without the messages hidden from the prompt.
 let tokens = $derived(tokenEstimate(() => memoryStore.selectedMessages.reduce((sum, m) => m.excludedFromPrompt ? sum : sum + countTokens(m.content, m.model ?? undefined), 0)));
</script>
{#if memoryStore.selection}
 <div class="scene-selection-bar" role="region" aria-label="Select chapter">
  <span class={{ 'is-count': count }}>{count ? `${count} selected · ${tokens === null ? '…' : `~${tokens.toLocaleString()}`} tok` : memoryStore.selection.startId ? 'Choose the last message with ↑ in its actions.' : memoryStore.selection.endId ? 'Choose the first message with ↓ in its actions.' : 'Mark the first message with ↓ and the last with ↑ in their actions.'}</span>
  {#if memoryStore.selectionError}<p role="alert">{memoryStore.selectionError}</p>{/if}
  <div><Button variant="ghost" size="sm" onclick={() => memoryStore.selection = null}>Cancel</Button><Button size="sm" disabled={memoryStore.saving || !!memoryStore.selectionError || !memoryStore.selectedMessages.some((m) => !m.excludedFromPrompt)} onclick={() => memoryStore.summarizeSelection()}>Generate chapter</Button></div>
 </div>
{/if}
<style>
 .scene-selection-bar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.5rem; padding:.65rem 1rem; background:var(--color-bg-secondary); border-bottom:1px solid var(--color-border); font-family:var(--font-ui); font-size:.8rem; }
 .scene-selection-bar>span { flex:1; min-width:10rem; }
 /* The count is short, so it shares the buttons' line; only the instructions claim room. */
 .scene-selection-bar>span.is-count { min-width:0; white-space:nowrap; }
 .scene-selection-bar>p { color:var(--color-warning); font-size:.75rem; flex-basis:100%; }
 .scene-selection-bar>div { display:flex; gap:.4rem; margin-left:auto; }
</style>
