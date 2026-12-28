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

/** Anything open over the chat or the landing screen: a chat-area overlay, a side panel,
 *  or the prompt inspector. */
export function panelOpen(): boolean {
	return uiStore.activeOverlay !== null || uiStore.settingsOpen || uiStore.libraryOpen || uiStore.debugPanelOpen;
}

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
export function builderOpen(): boolean {
	return uiStore.settingsOpen && uiStore.settingsPage === 'prompt-builder';
}

/** The bar's Settings tab. From the builder, and whenever it was the last page left open, it
 *  lands on the list. */
export function toggleSettingsTab(): void {
	const fromBuilder = builderOpen();
	if (uiStore.settingsPage === 'prompt-builder') {
		uiStore.gotoSettingsPage('root');
		uiStore.pageFromBar = true;
	}
	if (!fromBuilder) uiStore.toggleSettings(flushPanels);
}

/** The chat is on screen with nothing but its own tools over it. */
export function inChat(): boolean {
	return !!chatStore.activeChatId && !uiStore.welcomeOpen && !uiStore.libraryOpen && !uiStore.settingsOpen &&
		uiStore.activeOverlay !== 'presetControls';
}
