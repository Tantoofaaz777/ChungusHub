/** The toggle states `{{if}}` blocks test, read from the stores for a preset. */
import type { PromptPreset } from '#lib/types/database.ts';
import { presetControlsStore } from '#lib/stores/presetControls.svelte.ts';
import { toggleStates, type ToggleState } from './if-blocks';

export function presetToggles(preset: PromptPreset | null): ToggleState {
	return toggleStates(preset?.controls, presetControlsStore.valuesFor(preset?.id ?? null));
}
