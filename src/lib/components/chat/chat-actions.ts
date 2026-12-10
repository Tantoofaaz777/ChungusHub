/**
 * The open chat's own actions, shared by every surface that offers them: the composer's
 * Chat actions menu and, in the mobile layout beta, the chat header's ⋮ menu. Each one is
 * the whole act, guards and failure toasts included, so two menus offering the same row
 * cannot drift apart on what it does.
 */
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { chatSearch } from '#lib/stores/chatSearch.svelte.ts';
import { uiStore } from '#lib/stores/ui.svelte.ts';
import { messageStore } from '#lib/stores/messages.svelte.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { pinChatShortcut } from '#lib/services/android-client.ts';

/** Back to the welcome landing. A real exit, not just raising the layer: the chat closes to
 *  the boot zero state. A dispatched generation keeps its own chat and stream meanwhile. */
export async function goHomeFromChat(): Promise<void> {
	if (uiStore.guardBlocksNav() || messageStore.warnIfNavigationBusy()) return;
	try { await chatStore.goHome(); }
	catch (error) { toastStore.failed('go home', error); }
}

/** The Chats browser, which with a chat open lists this character's chats. */
export function openCharacterChats(): void {
	uiStore.openChats();
}

/** Another chat with this story's character, greeting and all. Creating a chat still needs
 *  the mutation guard. Callers disable the row without a library character, so a missing
 *  one stays a loud error rather than minting a characterless chat. */
export function startChatWithCharacter(characterEntryId: string | undefined): void {
	if (messageStore.warnIfBusy()) return;
	if (!characterEntryId) throw new Error('New chat: this story has no library character');
	uiStore.startNewChat(undefined, characterEntryId);
}

/** Raises the find-in-chat bar over the message list. Legal mid-stream. */
export function findInChat(): void {
	chatSearch.show();
}

/** Pins the open chat to the Android home screen. */
export async function pinOpenChatShortcut(): Promise<void> {
	const chat = chatStore.activeChat;
	if (!chat) return;
	try { await pinChatShortcut(chat.id, chat.title); }
	catch (error) { toastStore.failed('create the chat shortcut', error); }
}
