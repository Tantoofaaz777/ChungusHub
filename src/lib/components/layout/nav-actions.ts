/**
 * The shell's navigation acts, shared by the desktop rail (TitleBar), the touch layout's
 * navigation bar (NavBar) and the chat header, so the two cannot drift apart on what
 * "Home" or "close everything" does.
 */
import { uiStore, type OverlayType } from '#lib/stores/ui.svelte.ts';
import { memoryStore } from '#lib/memory/scene-store.svelte.ts';
import { promptTokensStore } from '#lib/stores/promptTokens.svelte.ts';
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

export type Tool = { overlay: OverlayType; icon: 'slidersH' | 'brain' | 'threads'; label: string; hint: string };

/** The chat-area panels behind Tools in the touch layout (Prompt Builder and Prompt Debug
 *  follow them). Preset Controls is not here: on touch it is a sheet from the composer,
 *  beside Author's notes. */
export const TOOLS: Tool[] = [
	{ overlay: 'memory', icon: 'brain', label: 'Memory', hint: 'What the story keeps' },
	{ overlay: 'threads', icon: 'threads', label: 'Threads', hint: 'Readers react to the story' }
];

/** One of the Tools panels is open. */
export function toolOpen(): boolean {
	return uiStore.debugPanelOpen || TOOLS.some((t) => t.overlay === uiStore.activeOverlay);
}

/** What the desktop rail marks on its own buttons, one tap down in the touch layout: a
 *  prompt warning, or memory behind or failing. Drawn as a dot on the chat header's Tools. */
export function toolsNeedLook(): boolean {
	const standing = memoryStore.standing;
	return !!promptTokensStore.warning || standing.kind === 'behind' || standing.kind === 'error';
}

/** The chat is on screen with nothing but its own tools over it. The touch layout leaves
 *  the navigation bar out there: the header carries the way back and the tools, and
 *  the bottom of the screen belongs to the composer. Preset Controls is one of the bar's
 *  destinations, so the bar stays up under it wherever it was opened from. */
export function inChat(): boolean {
	return !!chatStore.activeChatId && !uiStore.welcomeOpen && !uiStore.libraryOpen && !uiStore.settingsOpen &&
		uiStore.activeOverlay !== 'presetControls';
}

/** Where the screen on view sits along the touch navigation bar (Chats 0, Library 1,
 *  Preset 2, Settings 3), or null for a panel the bar does not name (Memory, Threads, the
 *  prompt inspector, the Chats browser). Home and an open chat with nothing over it are
 *  both Chats. */
export function navIndex(): number | null {
	if (uiStore.settingsOpen) return 3;
	if (uiStore.activeOverlay === 'presetControls') return 2;
	if (uiStore.libraryOpen) return 1;
	if (uiStore.activeOverlay === null && !uiStore.debugPanelOpen) return 0;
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
