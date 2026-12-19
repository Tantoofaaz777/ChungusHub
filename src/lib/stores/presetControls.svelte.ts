/**
 * The reader's preset controls, as each chat holds them.
 *
 * Preset authors expose friendly widgets (toggles, sliders, selects, …) bound to macros. What
 * a reader picks on them, and which of the author's setups they adopted as their baseline,
 * belong to ONE chat and ONE preset: they ride the chat's `featureState`, so a chat nobody
 * has tuned reads every control on its author's default, and a duplicate or a branch carries
 * its source's choices with it.
 *
 * This is the reactive door to that state. The generation path reads the fresh chat row
 * instead, through `chatPresetValues` (types/chat.ts).
 */
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { normalizeChatFeatureState, type Chat, type ChatPresetControls } from '#lib/types/chat.ts';

/** One shared object for "nothing tuned here", so a read never allocates. */
const UNTUNED: ChatPresetControls = Object.freeze({ values: Object.freeze({}) });

type ControlsByPreset = Record<string, ChatPresetControls>;
type ChatRow = Pick<Chat, 'id' | 'featureState'>;

class PresetControlsStore {
	/** Chat id → writes still on the wire. The chat row only changes once the server has
	 *  answered, and a text field or slider that waited for that would fight the hand on it. */
	private pending = $state.raw<Record<string, ControlsByPreset>>({});

	/** One preset's values in one chat, keyed by the control's macro name. */
	valuesFor(chat: ChatRow | null, presetId: string | null): Record<string, unknown> {
		return this.read(chat, presetId).values;
	}

	/** The kit id the reader adopted in this chat; null means the per-control defaults. An id
	 *  naming no existing kit is kept, not pruned: the page derives it to the defaults, and
	 *  pruning would turn an author's unsaved kit delete into permanent loss. */
	setupFor(chat: ChatRow | null, presetId: string | null): string | null {
		return this.read(chat, presetId).setup ?? null;
	}

	/** Set one control's value, keyed by the control's macro name, and persist. */
	setValue(chat: ChatRow, presetId: string, macro: string, value: unknown): void {
		this.write(chat, presetId, (held) => ({ ...held, values: { ...held.values, [macro]: value } }));
	}

	/** Forget a control's value so it falls back to the author's default. Deleting the key
	 *  rather than writing the default in is what keeps "back to the author's" meaningful:
	 *  a stored copy would freeze today's default and stop tracking a preset update. */
	clearValue(chat: ChatRow, presetId: string, macro: string): void {
		this.write(chat, presetId, (held) => {
			const { [macro]: _dropped, ...values } = held.values;
			return { ...held, values };
		});
	}

	/** Adopt a configuration in one write: the values a kit names, every other macro the
	 *  preset owns cleared, and the kit remembered as the baseline (null = the defaults). */
	adopt(
		chat: ChatRow,
		presetId: string,
		setup: string | null,
		writes: Record<string, unknown>,
		clearMacros: string[]
	): void {
		this.write(chat, presetId, (held) => {
			const values = { ...held.values, ...writes };
			for (const macro of clearMacros) delete values[macro];
			return setup === null ? { values } : { values, setup };
		});
	}

	private all(chat: ChatRow): ControlsByPreset {
		return this.pending[chat.id] ?? normalizeChatFeatureState(chat.featureState).presetControls ?? {};
	}

	private read(chat: ChatRow | null, presetId: string | null): ChatPresetControls {
		return (chat && presetId ? this.all(chat)[presetId] : null) ?? UNTUNED;
	}

	private write(chat: ChatRow, presetId: string, change: (held: ChatPresetControls) => ChatPresetControls): void {
		const next = { ...this.all(chat), [presetId]: change(this.read(chat, presetId)) };
		this.pending = { ...this.pending, [chat.id]: next };
		void chatStore
			.updateChatFeatureState(chat.id, { presetControls: next })
			.catch((error) => toastStore.failed('save that preset control', error))
			.finally(() => {
				if (this.pending[chat.id] !== next) return; // a later write is still on its way
				const { [chat.id]: _saved, ...rest } = this.pending;
				this.pending = rest;
			});
	}
}

export const presetControlsStore = new PresetControlsStore();
