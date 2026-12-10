<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { viewport } from '#lib/stores/viewport.svelte.ts';
	import ExpandableTextarea from '#lib/components/ui/ExpandableTextarea.svelte';
	import Toggle from '#lib/components/ui/Toggle.svelte';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { characterNoteVersionId, normalizeCharacterAuthorsNote, type CharacterAuthorsNote } from '../../../../shared/character-authors-note';

	let { chatId, onClose }: { chatId: string; onClose: () => void } = $props();

	// Capture both owners so a pending edit follows the chat and card version it began on.
	const targetChatId = untrack(() => chatId);
	const targetCharacterId = untrack(() => chatStore.activeChat?.id === targetChatId
		? chatStore.activeChat.characterId : null);
	let character = $derived(characterLibraryStore.entries.find(entry =>
		entry.id === targetCharacterId && entry.type === 'character') ?? null);
	const targetVersionId = untrack(() => targetCharacterId
		? characterNoteVersionId(character, chatStore.activeChat?.characterVersionId)
		: null);
	const targetVersion = $derived(targetVersionId ? characterLibraryStore.getVersion(targetVersionId) : null);
	const savedCharacterNote = $derived(targetVersionId
		? characterLibraryStore.authorsNoteForVersion(character, targetVersionId)
		: character?.characterAuthorsNote);
	const initial = untrack(() => chatStore.featureState(targetChatId).authorsNote);
	let text = $state(initial.text);
	let characterNote = $state(normalizeCharacterAuthorsNote(untrack(() => savedCharacterNote)));
	let characterDirty = $state(false);
	let pendingWrites = $state(0);
	let closing = $state(false);
	let mounted = true;
	let dirty = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let lastWrite: Promise<void> = Promise.resolve();
	// A second chat using the same version may update its note while this dialog is open.
	// Refresh idle editors, preserving text this editor has not saved yet.
	$effect(() => {
		const saved = savedCharacterNote;
		if (!characterDirty && pendingWrites === 0) characterNote = normalizeCharacterAuthorsNote(saved);
	});

	function flush(): Promise<void> {
		clearTimeout(timer);
		timer = undefined;
		if (!dirty && !characterDirty) return lastWrite;
		const saveChat = dirty;
		const saveCharacter = characterDirty;
		const chatText = text;
		const privateNote = { ...characterNote };
		dirty = false;
		characterDirty = false;
		pendingWrites++;
		// Serialize snapshots: a delayed request must never overwrite newer typing.
		lastWrite = lastWrite.catch(() => undefined).then(async () => {
			const writes: Promise<unknown>[] = [];
			if (saveChat) writes.push(chatStore.updateChatFeatureState(targetChatId, { authorsNote: { text: chatText } })
				.catch(error => { dirty = true; throw error; }));
			if (saveCharacter && targetCharacterId) writes.push(characterLibraryStore.updateCharacterAuthorsNote(targetCharacterId, privateNote, targetVersionId)
				.catch(error => { characterDirty = true; throw error; }));
			const results = await Promise.allSettled(writes);
			const failed = results.find(result => result.status === 'rejected');
			if (failed?.status === 'rejected') throw failed.reason;
		}).finally(() => { pendingWrites--; });
		return lastWrite;
	}

	function persist(): void {
		void flush().catch((error) => {
			toastStore.failed("save author's notes", error);
		});
	}

	function edit(value: string): void {
		text = value;
		dirty = true;
		clearTimeout(timer);
		timer = setTimeout(persist, 400);
	}

	function editCharacter(updates: Partial<CharacterAuthorsNote>, immediate = false): void {
		characterNote = { ...characterNote, ...updates };
		characterDirty = true;
		clearTimeout(timer);
		if (immediate) persist();
		else timer = setTimeout(persist, 400);
	}

	// The composer mounts this editor only while it is open, and a dialog that mounts already
	// open has nothing to animate from: its motion belongs to `open` changing. So it mounts
	// shut, opens once mounted, and on close shuts first and leaves once the sheet is down.
	let shown = $state(false);
	let left = false;
	function leave(): void {
		if (left || !mounted) return;
		left = true;
		onClose();
	}

	async function close(): Promise<void> {
		if (closing) return;
		closing = true;
		try {
			await flush();
			if (!mounted) return;
			shown = false;
			// Backstop for a motion that never reports its end (reduced motion, a hidden tab).
			setTimeout(leave, 600);
		} catch (error) {
			toastStore.failed("save author's notes", error);
		} finally {
			closing = false;
		}
	}

	// Also commit when navigation unmounts the editor or the browser backgrounds it.
	onDestroy(() => {
		mounted = false;
		if (dirty || characterDirty) persist();
		else clearTimeout(timer);
	});
	onMount(() => {
		// After mount, so the dialog's block is created by an update of its own and plays its
		// intro. Not a frame later: a frame never comes in a hidden tab.
		shown = true;
		const hide = () => { if (dirty || characterDirty) persist(); };
		const visibility = () => { if (document.hidden) hide(); };
		window.addEventListener('pagehide', hide);
		document.addEventListener('visibilitychange', visibility);
		return () => {
			window.removeEventListener('pagehide', hide);
			document.removeEventListener('visibilitychange', visibility);
		};
	});
</script>

<!-- On a touch screen, a tall sheet: notes are written at length, and a centred box with the
     keyboard up is squeezed into what is left between them. `fill` keeps the sheet one height
     whatever the notes hold, so it does not jump as sections open; only its grip drags it.
     Like the other sheets: centred title, no X, closed by the grip or the backdrop. -->
<Dialog open={shown} onClose={close} onClosed={leave} title="Author's notes" size="lg"
	titleAlign={viewport.desktopLayout ? 'left' : 'center'} titleDivider={viewport.desktopLayout}
	hideClose={!viewport.desktopLayout}
	placement={viewport.desktopLayout ? 'center' : 'sheet'} fill={!viewport.desktopLayout} bare>
	<div class="notes-form panel-scroll">
		<section class="notes-section" aria-labelledby="chat-notes-heading">
		<h3 id="chat-notes-heading">This chat</h3>
		<p>Notes for this conversation only.</p>
		<label class="sr-only" for="authors-notes-text">Author's notes</label>
		<ExpandableTextarea
			id="authors-notes-text"
			value={text}
			onValueChange={edit}
			dialogTitle="Author's notes"
			placeholder="Tone, pacing, or direction for this story…"
			rows={5}
			maxHeight={260}
			class="input-base w-full px-3 py-2 text-sm text-text-primary"
			disabled={closing}
		/>
		</section>
		{#if character}
			<section class="notes-section character-notes" aria-labelledby="character-notes-heading">
				<h3 id="character-notes-heading">Character Author's Note <span>(Private)</span></h3>
				<p>
					{#if targetVersion}Used by chats on {targetVersion.name}.
					{:else}Used by chats with {character.identity.name}.{/if}
					This note stays private in Chungus.
				</p>
				<label class="sr-only" for="character-authors-note">Character Author's Note</label>
				<ExpandableTextarea
					id="character-authors-note" value={characterNote.text}
					onValueChange={(value) => editCharacter({ text: value })}
					dialogTitle="Character Author's Note" placeholder="Persistent direction for this character…"
					rows={5} maxHeight={260} class="input-base w-full px-3 py-2 text-sm text-text-primary" disabled={closing}
				/>
				<div class="notes-toggle">
					<span>Use character author's note</span>
					<Toggle checked={characterNote.enabled} onchange={(enabled) => editCharacter({ enabled }, true)}
						disabled={closing} label="Use character author's note" size="sm" />
				</div>
				<fieldset disabled={closing || !characterNote.enabled}>
					<legend class="sr-only">Combine with this chat's author's notes</legend>
					{#each [
						{ value: 'replace', label: "Replace Author's Note" },
						{ value: 'before', label: "Top of Author's Note" },
						{ value: 'after', label: "Bottom of Author's Note" }
					] as option}
						<label class="notes-position">
							<input type="radio" name="character-note-position" value={option.value}
								checked={characterNote.position === option.value}
								onchange={() => editCharacter({ position: option.value as CharacterAuthorsNote['position'] }, true)} />
							{option.label}
						</label>
					{/each}
				</fieldset>
			</section>
		{/if}
	</div>
</Dialog>

<style>
	.notes-form {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		min-height: 0;
		padding: 1.25rem;
		/* Match the header's inset without reserving an unused scrollbar on the right. */
		scrollbar-gutter: auto;
	}
	.notes-section { display: flex; flex-direction: column; gap: 0.65rem; min-width: 0; }
	.notes-section h3 { margin: 0; font-family: var(--font-ui); font-size: 0.85rem; font-weight: 600; }
	.notes-section h3 span, .notes-section p { color: var(--color-text-muted); }
	.notes-section p { margin: 0; font-family: var(--font-ui); font-size: 0.75rem; line-height: 1.5; }
	.character-notes { border-top: 1px solid var(--color-border); padding-top: 1rem; margin-top: 0.25rem; }
	.notes-toggle { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; font-family: var(--font-ui); font-size: 0.8rem; }
	.notes-section fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.6rem; }
	.notes-section fieldset:disabled { opacity: 0.5; }
	.notes-position { display: flex; align-items: center; gap: 0.5rem; font-family: var(--font-ui); font-size: 0.8rem; }
	.notes-position input { accent-color: var(--color-accent); }

</style>
