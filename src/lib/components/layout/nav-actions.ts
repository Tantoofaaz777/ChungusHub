/**
 * The shell's navigation acts, shared by the desktop rail (TitleBar), the touch layout's
 * top bar (TopBar) and the composer's + sheet, so they cannot drift apart on what
 * "Home" or "close everything" does.
 */
import { uiStore } from '#lib/stores/ui.svelte.ts';
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { messageStore } from '#lib/stores/messages.svelte.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { lorebookStore } from '#lib/lorebook/store.svelte.ts';

/** Pending lorebook edits are written before any panel they live in goes away. */
export const flushPanels = () => lorebookStore.flush();

/** Back to Home: the open chat closes and every panel with it. */
export async function goHome(): Promise<void> {
	if (uiStore.guardBlocksNav() || messageStore.warnIfNavigationBusy()) return;
	try {
		await flushPanels();
		await chatStore.goHome();
		uiStore.closeOverlay();
		uiStore.closeSettings();
		uiStore.closeLibrary();
		uiStore.closeDebugPanel();
	} catch (error) {
		toastStore.failed('go home', error);
	}
}

/** Settings is showing the Prompt Builder. */
function builderOpen(): boolean {
	return uiStore.settingsOpen && uiStore.settingsPage === 'prompt-builder';
}

/** The bar's Settings tab. From the builder, and whenever it was the last page left open, it
 *  lands on the list. */
export function toggleSettingsTab(): void {
	const fromBuilder = builderOpen();
	if (uiStore.settingsPage === 'prompt-builder') uiStore.gotoSettingsPage('root');
	if (!fromBuilder) uiStore.toggleSettings(flushPanels);
}

/** The chat is on screen with nothing but its own tools over it. */
export function inChat(): boolean {
	return !!chatStore.activeChatId && !uiStore.welcomeOpen && !uiStore.libraryOpen && !uiStore.settingsOpen &&
		uiStore.activeOverlay !== 'presetControls';
}

/** Where the screen on view sits along the touch top bar (Settings 0, Characters 1,
 *  Lorebooks 2, Preset Controls 3, Personas 4), with Home and an open chat below them all
 *  at -1, or null for a screen that pushes in on its own (Memory, Threads, the prompt
 *  inspector, the Chats browser). */
export function navIndex(): number | null {
	if (uiStore.settingsOpen) return 0;
	if (uiStore.libraryOpen) return { characters: 1, lorebooks: 2, personas: 4 }[uiStore.libraryTab];
	if (uiStore.activeOverlay === 'presetControls') return 3;
	if (uiStore.activeOverlay === null && !uiStore.debugPanelOpen) return -1;
	return null;
}

let lastIndex: number | null | undefined;
let lastStep = 0;

/** The last step along the bar: +1 toward the right, -1 toward the left, 0 when either end
 *  is a screen the bar does not name. Idempotent within one change, so the screen leaving
 *  and the screen arriving read the same step whichever asks first; Workspace also asks on
 *  every change, so a step is always measured from the screen really on view before it. */
export function screenStep(): number {
	const index = navIndex();
	if (index !== lastIndex) {
		lastStep = index !== null && lastIndex != null ? Math.sign(index - lastIndex) : 0;
		lastIndex = index;
	}
	return lastStep;
}
