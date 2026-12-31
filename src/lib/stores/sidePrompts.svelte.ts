/**
 * Running a side prompt: the dialog's state and the one answer waiting for review.
 *
 * A run shows in the strip above the composer and opens the dialog once there is an answer to
 * review. Nothing is saved until the reader saves it, and closing the dialog keeps the answer,
 * so a stray click never throws a generation away. An answer written by hand goes through the
 * same review and save, without a run.
 */
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { uiStore } from '#lib/stores/ui.svelte.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import { sidePromptResultsStore } from '#lib/stores/sidePromptResults.svelte.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { llmService } from '#lib/services/llm/provider.ts';
import { buildSidePromptMessages } from '#lib/services/sidePromptService.ts';
import { buildLiveMacroContext } from '#lib/utils/live-macro-context.ts';
import { activeSideResults, parseSidePromptArg, resolveTurnRange } from '#shared/side-prompts.ts';

export interface SidePromptDraft {
	id: string;
	chatId: string;
	promptId: string;
	from: number;
	to: number;
	anchorId: string;
	anchorVariantId: string | null;
	content: string;
	phase: 'generating' | 'ready' | 'error';
	error: string;
	model: string;
	reasoning: string;
	response: string;
	/** Set on an answer written by hand: the text its editor opened with. */
	written?: string;
}

class SidePromptStore {
	open = $state(false);
	draft = $state<SidePromptDraft | null>(null);
	saving = $state(false);
	private abort: AbortController | null = null;

	show(): void {
		this.open = true;
		void this.loadOpenChat();
	}

	close(): void {
		this.open = false;
		// A hand-written answer nobody typed in holds no work, and would block the next run.
		if (this.draft?.written !== undefined && this.draft.content === this.draft.written) this.draft = null;
	}

	private async loadOpenChat(): Promise<void> {
		try { await sidePromptResultsStore.load(chatStore.activeChatId); }
		catch (error) { toastStore.failed('load side prompt results', error); }
	}

	/** `/sideprompt`: bare opens the library page (or the answer still waiting for review here),
	 *  a name (with an optional range) runs it. */
	async command(arg: string): Promise<void> {
		const call = parseSidePromptArg(arg);
		if (!call) {
			toastStore.warning('/sideprompt takes a name and a range, for example: inventory 1-60');
			return;
		}
		if (!call.name) {
			// An unsaved answer is only reachable from here and the chat menu, so it comes first.
			if (this.draft?.phase === 'ready' && this.draft.chatId === chatStore.activeChatId) this.show();
			else {
				uiStore.gotoSettingsPage('engines');
				uiStore.settingsEngineId = 'side-prompts';
				uiStore.openSettings();
			}
			return;
		}
		const prompt = featurePromptsStore.sidePromptByName(call.name);
		if (!prompt) {
			const names = featurePromptsStore.sidePrompts.map((entry) => entry.name).join(', ');
			toastStore.warning(names
				? `No side prompt named "${call.name}". You have: ${names}`
				: 'You have no side prompts yet. Create one in Settings → Engines → Side Prompts.');
			return;
		}
		await this.run(prompt.id, call.from, call.to);
	}

	/** Why an answer cannot be asked for right now, or null. */
	private busy(): string | null {
		const draft = this.draft;
		if (!draft) return null;
		return draft.phase === 'error' ? null : 'Save or discard the current side prompt answer first';
	}

	/** Write an answer by hand for a range: it opens on the answer in force, ready to rewrite,
	 *  and saves like a run's. No model is called, so the engine switch does not apply. */
	async write(promptId: string, from?: number, to?: number): Promise<void> {
		const refused = this.busy();
		if (refused) {
			toastStore.warning(refused);
			return;
		}
		const chatId = chatStore.activeChatId;
		if (!chatId) return;
		try { await sidePromptResultsStore.load(chatId); }
		catch (error) {
			toastStore.failed('load side prompt results', error);
			return;
		}
		if (chatStore.activeChatId !== chatId || this.busy()) return;
		const path = chatStore.currentChatState?.activePath ?? [];
		const range = resolveTurnRange(path.length, from, to);
		if (!range) {
			toastStore.warning(path.length ? `This story runs from turn 1 to ${path.length}` : 'This chat has no turns yet');
			return;
		}
		const anchor = path[range.to - 1];
		const content = activeSideResults(sidePromptResultsStore.results, path).get(promptId)?.content ?? '';
		this.draft = {
			id: crypto.randomUUID(), chatId, promptId, from: range.from, to: range.to,
			anchorId: anchor.id, anchorVariantId: anchor.selectedVariantId ?? null,
			content, written: content, phase: 'ready', error: '', model: '', reasoning: '', response: ''
		};
		this.open = true;
	}

	async run(promptId: string, from?: number, to?: number): Promise<void> {
		const refused = this.busy();
		if (refused) {
			toastStore.warning(refused);
			if (this.draft?.phase === 'ready') this.show();
			return;
		}
		const chatId = chatStore.activeChatId;
		const prompt = featurePromptsStore.sidePrompts.find((entry) => entry.id === promptId);
		if (!chatId || !prompt) return;
		if (!featurePromptsStore.sidePromptsEnabled) {
			toastStore.warning('Side Prompts is switched off in Settings → Engines');
			return;
		}
		if (!prompt.prompt.trim()) {
			toastStore.warning(`"${prompt.name}" has no prompt text yet`);
			return;
		}
		const path = [...(chatStore.currentChatState?.activePath ?? [])];
		const range = resolveTurnRange(path.length, from, to);
		if (!range) {
			toastStore.warning(path.length ? `This story runs from turn 1 to ${path.length}` : 'This chat has no turns yet');
			return;
		}
		const turns = path.slice(range.from - 1, range.to).filter((turn) => !turn.excludedFromPrompt);
		if (!turns.length) {
			toastStore.warning('Every message in that range is hidden from the prompt');
			return;
		}
		const anchor = path[range.to - 1];
		const target = { engine: 'side-prompts' } as const;
		const controller = new AbortController();
		this.abort?.abort();
		this.abort = controller;
		this.draft = {
			id: crypto.randomUUID(), chatId, promptId, from: range.from, to: range.to,
			anchorId: anchor.id, anchorVariantId: anchor.selectedVariantId ?? null,
			content: '', phase: 'generating', error: '', model: llmService.modelFor(target), reasoning: '', response: ''
		};
		const draft = this.draft;
		this.open = false;
		const current = () => !controller.signal.aborted && this.draft === draft;
		try {
			await sidePromptResultsStore.load(chatId);
			if (!current() || chatStore.activeChatId !== chatId) throw new Error('The chat changed before the request was sent. Run it again.');
			const context = {
				...buildLiveMacroContext({ chatMessages: turns, historyOnly: true, target }),
				chatMessages: turns,
				sidePrompts: sidePromptResultsStore.valuesFor(chatId, path)
			};
			const messages = buildSidePromptMessages({
				template: prompt.prompt, turns, context,
				previous: activeSideResults(sidePromptResultsStore.results, path).get(promptId)?.content ?? ''
			});
			const result = await llmService.complete(target, {
				source: 'side-prompts', signal: controller.signal, messages,
				onToken: (text) => { if (current()) draft.response += text; },
				onThinkingToken: (text) => { if (current()) draft.reasoning += text; }
			});
			if (!current()) return;
			const content = result.content.trim();
			if (!content) throw new Error('The model returned an empty answer');
			draft.content = content;
			draft.phase = 'ready';
			if (chatStore.activeChatId === chatId) this.open = true;
			else toastStore.info(`Side prompt "${prompt.name}" is ready. Type /sideprompt in its chat to review it.`);
		} catch (error) {
			if (!current()) return;
			draft.error = error instanceof Error ? error.message : String(error);
			draft.phase = 'error';
			if (chatStore.activeChatId !== chatId) toastStore.failed(`run side prompt "${prompt.name}"`, error);
		} finally {
			if (this.abort === controller) this.abort = null;
		}
	}

	async regenerate(): Promise<void> {
		const draft = this.draft;
		if (!draft || draft.phase === 'generating' || chatStore.activeChatId !== draft.chatId) return;
		this.draft = null;
		await this.run(draft.promptId, draft.from, draft.to);
	}

	/** Stop the call, or drop the answer under review, and leave the dialog. */
	discard(): void {
		this.abort?.abort();
		this.abort = null;
		this.draft = null;
		this.open = false;
	}

	async save(): Promise<void> {
		const draft = this.draft;
		if (!draft || draft.phase === 'generating' || this.saving || !draft.content.trim()) return;
		this.saving = true;
		try {
			await sidePromptResultsStore.save({
				chatId: draft.chatId, promptId: draft.promptId, content: draft.content.trim(),
				anchorId: draft.anchorId, anchorVariantId: draft.anchorVariantId,
				fromTurn: draft.from, toTurn: draft.to
			});
			if (this.draft === draft) this.draft = null;
			toastStore.success('Side prompt answer saved');
		} catch (error) {
			toastStore.failed('save the side prompt answer', error);
		} finally {
			this.saving = false;
		}
	}
}

export const sidePromptStore = new SidePromptStore();
