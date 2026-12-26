<script lang="ts">
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import Button from '#lib/components/ui/Button.svelte';
	import HoldToConfirmButton from '#lib/components/ui/HoldToConfirmButton.svelte';
	import Spinner from '#lib/components/ui/Spinner.svelte';
	import { isAndroidClient } from '#lib/services/android-client.ts';
	import { deleteAllData } from '#lib/services/wipe.ts';
	import { failureText } from '#lib/stores/toast.svelte.ts';

	let { open, onClose }: { open: boolean; onClose: () => void } = $props();

	const ANIMALS = [
		'otter', 'raccoon', 'badger', 'beaver', 'bison', 'camel', 'cheetah', 'dolphin', 'falcon', 'ferret',
		'gecko', 'giraffe', 'hedgehog', 'heron', 'koala', 'lemur', 'llama', 'lynx', 'meerkat', 'moose',
		'octopus', 'panda', 'pelican', 'penguin', 'rabbit', 'salamander', 'sloth', 'squirrel', 'turtle', 'walrus'
	];
	/** Held every time, whatever Delete confirmations says: nothing else here loses this much. */
	const HOLD_MS = 2000;

	// The app's own server answers on loopback inside its Android app, and nowhere else.
	const onPhone = isAndroidClient() && location.hostname === '127.0.0.1';

	let animal = $state('');
	let typed = $state('');
	let backupFirst = $state(true);
	let deleteBackups = $state(false);
	let busy = $state(false);
	let failure = $state('');
	const matches = $derived(typed.trim().toLowerCase() === animal);

	// A new animal and the safe choices on every opening.
	$effect(() => {
		if (!open) return;
		animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
		typed = '';
		backupFirst = true;
		deleteBackups = false;
		failure = '';
	});

	async function run(): Promise<void> {
		if (!matches || busy) return;
		busy = true;
		failure = '';
		try {
			await deleteAllData({ backupFirst: backupFirst && !deleteBackups, deleteBackups });
		} catch (error) {
			failure = failureText('delete the data', error);
			busy = false;
		}
	}
</script>

<Dialog {open} onClose={() => { if (!busy) onClose(); }} title="Delete all data" size="sm" placement="center">
	<div class="wipe">
		<p>
			Chats, characters, personas, lorebooks, memory, presets, connections and their API keys,
			pictures and settings will be deleted
			<strong>{onPhone ? 'on this phone' : 'on the server, for every device that uses it'}</strong>.
		</p>
		<label class="check">
			<input type="checkbox" checked={backupFirst && !deleteBackups} disabled={busy || deleteBackups}
				onchange={(e) => (backupFirst = e.currentTarget.checked)} />
			<span>Make a backup first</span>
		</label>
		<label class="check">
			<input type="checkbox" bind:checked={deleteBackups} disabled={busy} />
			<span>Also delete backups</span>
		</label>
		<label class="name">
			<span>Type <strong>{animal}</strong> to confirm</span>
			<input type="text" bind:value={typed} disabled={busy} autocomplete="off" autocapitalize="off"
				spellcheck="false" placeholder={animal} />
		</label>
		{#if failure}<p class="failed">{failure}</p>{/if}
		{#if busy}
			<p class="progress"><Spinner size="sm" /> Deleting…</p>
		{:else}
			<div class="actions">
				<Button variant="ghost" onclick={onClose}>Cancel</Button>
				<HoldToConfirmButton holdMs={HOLD_MS} shape="inline" disabled={!matches} onconfirm={run}>
					Delete
				</HoldToConfirmButton>
			</div>
		{/if}
	</div>
</Dialog>

<style>
	.wipe {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		font-family: var(--font-ui);
		font-size: 0.85rem;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}
	.wipe p { margin: 0; }
	.wipe strong { color: var(--color-text-primary); }
	.check {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		cursor: pointer;
	}
	.check input { accent-color: var(--color-accent); }
	.name {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.name input {
		width: 100%;
		padding: 0.55rem 0.7rem;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		color: var(--color-text-primary);
		/* 16px keeps a phone from zooming into the field. */
		font: inherit;
		font-size: 1rem;
	}
	.failed { color: var(--color-error); }
	.progress {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		color: var(--color-accent);
	}
	.actions {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.6rem;
		margin-top: 0.25rem;
	}
</style>
