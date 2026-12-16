/**
 * The open chat's saved side prompt answers.
 *
 * Data only, and deliberately free of the chat store: the live macro context and the token
 * meter read it, and both are imported from places the chat store reaches. Whoever shows a
 * chat names it through `load`.
 */
import { db } from '#lib/services/database.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import {
	sideMacroValues,
	type SaveSidePromptResult,
	type SidePromptResult,
	type SideTurn
} from '#shared/side-prompts.ts';

class SidePromptResultsStore {
	chatId = $state<string | null>(null);
	results = $state.raw<SidePromptResult[]>([]);
	private ticket = 0;

	async load(chatId: string | null): Promise<void> {
		if (chatId !== this.chatId) {
			this.chatId = chatId;
			this.results = [];
		}
		await this.refresh();
	}

	async refresh(): Promise<void> {
		const chatId = this.chatId;
		const ticket = ++this.ticket;
		if (!chatId) return;
		const results = await db.getSidePromptResults(chatId);
		if (ticket === this.ticket && chatId === this.chatId) this.results = results;
	}

	/** The `{{side::name}}` values for this chat's path; empty for any other chat. */
	valuesFor(chatId: string | null, path: readonly SideTurn[]): Record<string, string> {
		if (!chatId || chatId !== this.chatId) return {};
		return sideMacroValues(featurePromptsStore.sidePrompts, this.results, path);
	}

	async save(input: SaveSidePromptResult): Promise<void> {
		await db.saveSidePromptResult(input);
		await this.refresh();
	}

	async remove(chatId: string, id: string): Promise<void> {
		await db.deleteSidePromptResult(chatId, id);
		await this.refresh();
	}
}

export const sidePromptResultsStore = new SidePromptResultsStore();
