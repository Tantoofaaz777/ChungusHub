/** The toggle states `{{if}}` blocks test, read from the stores for a preset in one chat. */
import type { Chat } from '#lib/types/chat.ts';
import type { PromptPreset } from '#lib/types/database.ts';
import { presetControlsStore } from '#lib/stores/presetControls.svelte.ts';
import { toggleStates, type ToggleState } from './if-blocks';

export function presetToggles(preset: PromptPreset | null, chat: Pick<Chat, 'id' | 'featureState'> | null): ToggleState {
	return toggleStates(preset?.controls, presetControlsStore.valuesFor(chat, preset?.id ?? null));
}
