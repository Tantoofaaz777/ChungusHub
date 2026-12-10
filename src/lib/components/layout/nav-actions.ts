/**
 * The shell's navigation acts, shared by the classic title bar / desktop rail (TitleBar) and
 * the mobile layout beta's navigation pill (NavPill), so the two cannot drift apart on what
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

/** Lower every panel, leaving whatever was under them (the open chat, or Home) in view. */
export async function closeAllPanels(): Promise<void> {
	if (uiStore.guardBlocksNav()) return;
	try {
		await flushPanels();
		uiStore.closeOverlay();
		uiStore.closeSettings();
		uiStore.closeLibrary();
		uiStore.closeDebugPanel();
	} catch (error) {
		toastStore.failed('close the panel', error);
	}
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
