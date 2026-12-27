/** Manual scene summaries. Saved text replaces its source range; generating is only a draft. */
import { db as database } from '#lib/services/database.ts';
import { llmService } from '#lib/services/llm/provider.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
import { personaEntryFor, presetForClaim, toPromptCharacter } from '#lib/utils/chat-setup.ts';
import { presetToggles } from '#lib/utils/chat-toggles.ts';
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { expandPromptSelfRefs, expandPromptTemplate, withIfBlocks, type MacroContext } from '#lib/macros.ts';
import { markSceneBoundary } from './scene-selection';
import { parseChapterResponse } from './chapter-response';
import { formatMemorySource, generationSourcePrompt, previousGenerationSummaries } from './generation-context';
import { retainLocalChanges } from '#lib/utils/retain-local-changes.ts';
import type { Message } from '#lib/types/chat.ts';
import { chapterTitle, captureScene, matchesSceneSourceTurn, resolveScenes, scenePath, sceneSignature, sceneLevel, memoryLabel, prepareCompaction, type MemoryScene, type SceneSource, type MemoryLevel, type CompactionLevel, type MemoryChild } from '../../../shared/memory-scenes';

/** Only the current transcript and cast needed to resolve/generate manual summaries. */
export interface SceneChatContext {
	chatId: string;
	allMessages: Message[];
	leafId: string | null;
	characterId: string | null;
	characterVersionId: string | null;
	personaId: string | null;
	personaVersionId?: string | null;
	/** The chat's own preset claim; its toggles decide `{{if}}` blocks in the story text. */
	presetClaim?: string | null;
}

interface Draft {
	chatId: string; sceneId?: string; expectedRevision?: number; level: MemoryLevel; children: MemoryChild[];
	title: string; content: string; source: SceneSource[];
	phase: 'ready' | 'generating' | 'error'; error: string;
}

function sourceRangeOnPath(path: Message[], source: SceneSource[]): Message[] | null {
	const start = path.findIndex(message => message.id === source[0]?.id);
	if (start < 0) return null;
	const range = path.slice(start, start + source.length);
	return range.length === source.length && range.every((message, index) => matchesSceneSourceTurn(source[index], message)) ? range : null;
}

export class SceneMemoryStore {
	activeChatId = $state<string | null>(null);
	loaded = $state(false);
	refreshing = $state(false);
	loadError = $state('');
	scenes = $state<MemoryScene[]>([]);
	private ctx = $state.raw<SceneChatContext | null>(null);
	private ticket = 0;
	private abort: AbortController | null = null;
	private writingChats = $state.raw(new Set<string>());
	selection = $state<{ chatId: string; startId: string | null; endId: string | null; sceneId?: string; seed?: Pick<Draft, 'title' | 'content' | 'expectedRevision'> } | null>(null);
	compaction = $state<{ level: CompactionLevel; ids: string[]; sceneId?: string; seed?: Pick<Draft, 'title' | 'content' | 'expectedRevision'> } | null>(null);
	draft = $state<Draft | null>(null);
	/** Received text for the dialog's throttled counters; never persisted as chapter content. */
	generation = $state<{ id: string; model: string; reasoning: string; response: string } | null>(null);
	get saving() { return this.activeChatId !== null && this.writingChats.has(this.activeChatId); }
	private currentPath = $derived(this.ctx ? scenePath(this.ctx.allMessages, this.ctx.leafId) : []);
	private sceneStates = $derived(resolveScenes(this.scenes, this.currentPath, this.ctx?.allMessages ?? []));
	get path() { return this.currentPath; }
	get draftSourceMessages(): Message[] | null {
		const draft = this.draft;
		if (!draft || this.ctx?.chatId !== draft.chatId) return null;
		const all = new Map(this.ctx.allMessages.map(message => [message.id, message]));
		const messages = draft.source.map(source => {
			const message = all.get(source.id);
			return message && matchesSceneSourceTurn(source, message) ? message : undefined;
		});
		return messages.every((message): message is Message => !!message) ? messages : null;
	}
	get resolved() { return this.sceneStates; }
	get archivedMessageIds() { return new Set(this.resolved.filter((r) => r.status === 'active').flatMap((r) => r.scene.source.map((s) => s.id))); }
	get activeScenes() { return this.resolved.filter((r) => r.status === 'active').map((r) => r.scene); }
	get standing(): { kind: 'idle' | 'working' | 'behind' | 'error'; label: string; outstanding: number } {
		if (this.draft?.phase === 'generating') return { kind: 'working', label: `Generating ${this.draft.level}`, outstanding: 1 };
		const reviews = this.resolved.filter((r) => r.status === 'review').length;
		return { kind: reviews ? 'behind' : 'idle', label: reviews ? `${reviews} ${reviews === 1 ? 'memory needs' : 'memories need'} review` : 'Manual memory', outstanding: reviews };
	}
	get selectedMessages() {
		const s = this.selection;
		if (!s || s.chatId !== this.activeChatId || !s.startId || !s.endId) return [];
		const path = this.path, a = path.findIndex((m) => m.id === s.startId), b = path.findIndex((m) => m.id === s.endId);
		return a < 0 || b < 0 ? [] : path.slice(Math.min(a, b), Math.max(a, b) + 1);
	}
	get selectionError() {
		return this.chapterOverlaps(this.selectedMessages, this.selection?.sceneId)
			? 'This range overlaps a saved chapter. Review or remove that chapter first.' : '';
	}
	private chapterOverlaps(source: readonly { id: string }[], sceneId?: string) {
		if (!source.length) return false;
		const ids = new Set(source.map(message => message.id));
		return this.resolved.some(({ status, scene }) => (status === 'active' || status === 'covered') &&
			sceneLevel(scene) === 'chapter' && scene.id !== sceneId && scene.source.some(message => ids.has(message.id)));
	}

	async loadForChat(chatId: string) {
		const ticket = ++this.ticket;
		if (this.activeChatId !== chatId) { this.cancelDraft(); this.compaction = null; this.selection = null; this.ctx = null; this.scenes = []; this.loaded = false; }
		this.activeChatId = chatId;
		// Refreshing the same chat must not collapse expanded chapters or the transcript's controls.
		this.refreshing = this.loaded; this.loadError = '';
		const before = [...this.scenes];
		try {
			const scenes = await database.getMemoryScenes(chatId);
			if (ticket !== this.ticket || this.activeChatId !== chatId) return;
			this.scenes = retainLocalChanges(scenes, before, this.scenes); this.loaded = true;
		} catch (error) {
			if (ticket === this.ticket) this.loadError = error instanceof Error ? error.message : String(error);
			throw error;
		} finally { if (ticket === this.ticket) this.refreshing = false; }
	}
	clear() { ++this.ticket; this.cancelDraft(); this.compaction = null; this.activeChatId = null; this.ctx = null; this.scenes = []; this.selection = null; this.loaded = false; this.refreshing = false; this.loadError = ''; }
	async syncForPath(ctx: SceneChatContext) {
		if (this.activeChatId !== ctx.chatId) await this.loadForChat(ctx.chatId);
		if (this.activeChatId !== ctx.chatId) return;
		this.ctx = ctx;
		const selection = this.selection;
		if (selection?.startId || selection?.endId) {
			const pathIds = new Set(scenePath(ctx.allMessages, ctx.leafId).map(message => message.id));
			const startId = selection.startId && pathIds.has(selection.startId) ? selection.startId : null;
			const endId = selection.endId && pathIds.has(selection.endId) ? selection.endId : null;
			if (startId !== selection.startId || endId !== selection.endId) this.selection = { ...selection, startId, endId };
		}
	}
	async syncReload() { const id = this.activeChatId; if (id) await this.loadForChat(id); }
	startSelection(sceneId?: string) {
		if (!this.activeChatId) return;
		this.cancelDraft(); this.compaction = null;
		this.selection = { chatId: this.activeChatId, startId: null, endId: null, sceneId };
	}
	setBoundary(boundary: 'start' | 'end', id: string) {
		if (!this.activeChatId || !this.loaded || this.saving || this.draft) return;
		const selection = this.selection?.chatId === this.activeChatId ? this.selection : null;
		const bounds = markSceneBoundary(this.path, selection, boundary, id);
		if (!bounds) return;
		this.selection = { ...selection, chatId: this.activeChatId, ...bounds };
	}
	async summarizeSelection() {
		const range = this.selectedMessages, selection = this.selection;
		if (!selection || this.saving || this.draft || this.selectionError || !range.some((m) => !m.excludedFromPrompt)) return;
		const previous = this.scenes.find((s) => s.id === selection.sceneId);
		const index = this.path.findIndex((m) => m.id === range[0].id);
		this.draft = { level: 'chapter', children: [], chatId: selection.chatId, sceneId: selection.sceneId, expectedRevision: selection.seed?.expectedRevision ?? previous?.revision,
			title: selection.seed?.title ?? (previous ? chapterTitle(previous.title) : undefined) ?? `Chapter ${index + 1}–${index + range.length}`, content: selection.seed?.content ?? previous?.content ?? '',
			source: captureScene(range), phase: 'ready', error: '' };
		this.selection = null;
		if (!selection.seed?.content.trim()) await this.generateDraft();
	}
	reselectDraft() {
		const draft = this.draft;
		if (!draft) return;
		const seed = { title: draft.title, content: draft.content, expectedRevision: draft.expectedRevision };
		if (draft.level !== 'chapter') {
			this.openCompaction(draft.level);
			this.compaction = { level: draft.level, ids: draft.children.map(c => c.id), sceneId: draft.sceneId, seed };
			return;
		}
		this.startSelection(draft.sceneId);
		if (this.selection) this.selection = { ...this.selection, seed };
	}
	editScene(scene: MemoryScene) {
		if (this.activeChatId !== scene.chatId || this.saving) return;
		this.cancelDraft();
		// Review can accept edits to the same source turns. Switching versions or
		// repairing a broken range requires an explicit reselection.
		const range = sourceRangeOnPath(this.path, scene.source);
		this.compaction = null; this.selection = null;
		const level = sceneLevel(scene);
		let source = range ? captureScene(range) : scene.source.map(s => ({ ...s }));
		let children = (scene.children ?? []).map(c => ({ ...c }));
		if (level !== 'chapter' && range) {
			try { ({ source, children } = prepareCompaction(level, children.map(c => c.id), this.scenes, this.path, this.ctx?.allMessages, scene.id)); }
			catch { /* Keep the old references visible for review; reselect can repair missing sources. */ }
		}
		this.draft = { level, children, chatId: scene.chatId, sceneId: scene.id, expectedRevision: scene.revision,
			title: chapterTitle(scene.title), content: scene.content,
			source,
			phase: 'ready', error: '' };
	}
	openCompaction(level: CompactionLevel) {
		if (!this.activeChatId || !this.loaded || this.saving) return;
		this.cancelDraft(); this.selection = null;
		this.compaction = { level, ids: [] };
	}
	get compactionCandidates() {
		const c = this.compaction;
		if (!c) return [];
		const lower = c.level === 'arc' ? 'chapter' : 'arc';
		return resolveScenes(this.scenes.filter(s => s.id !== c.sceneId), this.path, this.ctx?.allMessages)
			.filter(r => sceneLevel(r.scene) === lower && r.status === 'active').sort((a, b) => a.start - b.start);
	}
	toggleCompactionSource(id: string) {
		const c = this.compaction;
		if (c) c.ids = c.ids.includes(id) ? c.ids.filter(v => v !== id) : [...c.ids, id];
	}
	get compactionError() {
		const c = this.compaction;
		if (!c) return '';
		try { prepareCompaction(c.level, c.ids, this.scenes, this.path, this.ctx?.allMessages, c.sceneId); return ''; }
		catch (error) { return error instanceof Error ? error.message : String(error); }
	}
	async createCompaction(generate: boolean) {
		const c = this.compaction;
		if (!c || !this.activeChatId || this.saving || this.compactionError) return;
		const { source, children } = prepareCompaction(c.level, c.ids, this.scenes, this.path, this.ctx?.allMessages, c.sceneId);
		this.draft = { level: c.level, children, source, chatId: this.activeChatId, sceneId: c.sceneId,
			expectedRevision: c.seed?.expectedRevision, title: c.seed?.title ?? `${memoryLabel(c.level)} ${this.scenes.filter(s => sceneLevel(s) === c.level).length + 1}`,
			content: c.seed?.content ?? '', phase: 'ready', error: '' };
		this.compaction = null;
		if (generate) await this.generateDraft();
	}
	async generateDraft() {
		const draft = this.draft;
		if (!draft || this.saving || draft.phase === 'generating') return;
		this.abort?.abort();
		const controller = this.abort = new AbortController();
		this.generation = null;
		draft.phase = 'generating'; draft.error = '';
		try {
			if (!featurePromptsStore.memoryEnabled) throw new Error(`Enable Chat Memory in Settings → Engines to generate a ${draft.level}, or write one below.`);
			const source = sourceRangeOnPath(this.path, draft.source);
			if (!source || source.some((message, index) => sceneSignature(message) !== draft.source[index].signature)) {
				throw new Error(draft.level === 'chapter' ? 'Source messages changed or are unavailable on this branch. Select the chapter range again.'
					: 'Source memories changed. Reselect the sources before generating.');
			}
			const messages = source.filter(message => !message.excludedFromPrompt);
			if (!messages.length) throw new Error('Every source message is hidden from the prompt.');
			const entry = characterLibraryStore.entries.find(e => e.id === this.ctx?.characterId);
			const character = entry ? toPromptCharacter(entry, characterLibraryStore.dataForVersion(entry, this.ctx?.characterVersionId ?? null)) : null;
			const persona = toPromptCharacter(personaEntryFor(this.ctx?.personaId ?? null, this.ctx?.personaVersionId ?? null));
			const charName = character?.name || 'Narrator', userName = persona?.name || 'User';
			const context: MacroContext = withIfBlocks({
				resolvedCharacters: character ? [character] : [], resolvedPersona: persona, chatMessages: messages,
				model: llmService.modelFor({ engine: 'memory' }),
				fallbackNames: { char: charName, user: userName }
			}, presetToggles(presetForClaim(this.ctx?.presetClaim ?? null), chatStore.activeChat));
			const expandSource = (text: string) => expandPromptSelfRefs(text, context);
			let transcript: string;
			if (draft.level === 'chapter') {
				if (this.chapterOverlaps(source, draft.sceneId)) throw new Error('This range now overlaps a saved chapter. Select the chapter range again.');
				transcript = messages.map(m => `[${m.role === 'assistant' ? charName : m.role === 'user' ? userName : 'System'}]\n${expandSource(m.content)}`).join('\n\n');
			} else {
				const prepared = prepareCompaction(draft.level, draft.children.map(c => c.id), this.scenes, this.path, this.ctx?.allMessages, draft.sceneId);
				if (JSON.stringify(prepared.children) !== JSON.stringify(draft.children) || JSON.stringify(prepared.source) !== JSON.stringify(draft.source)) throw new Error('Source memories changed. Reselect the sources before generating.');
				transcript = draft.children.map(c => formatMemorySource(this.scenes.find(s => s.id === c.id)!, expandSource)).join('\n\n');
			}
			const promptKey = draft.level === 'chapter' ? 'memoryScene' : draft.level === 'arc' ? 'memoryArc' : 'memoryVolume';
			const previous = previousGenerationSummaries(this.scenes, this.path, this.ctx?.allMessages ?? this.path,
				draft.chatId, draft.source, featurePromptsStore.memoryPreviousSummaries);
			const target = { engine: 'memory' } as const;
			this.generation = { id: crypto.randomUUID(), model: llmService.modelFor(target), reasoning: '', response: '' };
			const receive = (text: string, thinking: boolean) => {
				if (controller.signal.aborted || this.abort !== controller || this.draft !== draft || !this.generation) return;
				if (thinking) this.generation.reasoning += text; else this.generation.response += text;
			};
			const result = await llmService.complete(target, { source: 'memory', signal: controller.signal,
				onToken: text => receive(text, false), onThinkingToken: text => receive(text, true),
				messages: [{ role: 'system', content: expandPromptTemplate(featurePromptsStore.promptFor(promptKey), context) },
					{ role: 'user', content: generationSourcePrompt(draft.level, transcript, previous, expandSource) }] });
			if (controller.signal.aborted || this.abort !== controller || this.draft !== draft) return;
			const chapter = parseChapterResponse(result.content, memoryLabel(draft.level));
			if (chapter.title !== undefined) draft.title = chapter.title;
			draft.content = chapter.content; draft.phase = 'ready';
		} catch (error) {
			if (controller.signal.aborted || this.draft !== draft) return;
			draft.error = error instanceof Error ? error.message : String(error); draft.phase = 'error';
		} finally { if (this.abort === controller) { this.abort = null; this.generation = null; } }
	}
	cancelDraft() { this.abort?.abort(); this.abort = null; this.generation = null; this.draft = null; }
	private beginWrite(chatId: string) {
		this.writingChats = new Set([...this.writingChats, chatId]);
		return () => {
			const remaining = new Set(this.writingChats);
			remaining.delete(chatId);
			this.writingChats = remaining;
		};
	}
	async saveDraft() {
		const draft = this.draft;
		if (!draft || this.activeChatId !== draft.chatId || this.saving || draft.phase === 'generating') return;
		const finish = this.beginWrite(draft.chatId);
		draft.error = '';
		try {
			const saved = await database.saveMemoryScene({ id: draft.sceneId, chatId: draft.chatId, title: draft.title,
				content: draft.content, source: $state.snapshot(draft.source), expectedRevision: draft.expectedRevision,
				level: draft.level, children: $state.snapshot(draft.children) });
			if (this.activeChatId === saved.chatId) {
				if (this.draft !== draft) {
					// A reopened chat may have loaded before the write finished.
					void this.syncReload().catch(() => {});
				} else if (this.scenes.some(chapter => chapter.id === saved.id)) {
					this.scenes = this.scenes.map(chapter => chapter.id === saved.id && chapter.revision < saved.revision ? saved : chapter);
				} else if (!draft.sceneId) this.scenes = [...this.scenes, saved];
			}
			if (this.draft === draft) this.draft = null;
		} catch (error) { draft.error = error instanceof Error ? error.message : String(error); }
		finally { finish(); }
	}
	async removeScene(scene: MemoryScene) {
		if (this.activeChatId !== scene.chatId || this.saving) return;
		const finish = this.beginWrite(scene.chatId);
		try {
			await database.deleteMemoryScene(scene.chatId, scene.id, scene.revision);
			if (this.activeChatId === scene.chatId) this.scenes = this.scenes.filter(s => s.id !== scene.id);
		} finally { finish(); }
	}
}
export const memoryStore = new SceneMemoryStore();
