/**
 * Generation-path prompt builder.
 *
 * Gathers the real inputs from the db / preset service and defers to the pure assembler in
 * {@link ./prompt-assembly}, the single source of truth for the messages we send and the
 * token breakdown the live meters display. Keeping the IO here and the logic there lets both
 * the generation path and the (reactive, store-sourced) meters share one assembly.
 */

import { sideMacroValues } from '#shared/side-prompts.ts';
import type { CallTarget, LLMMessage } from '#lib/types/llm.ts';
import type { Chat, Message } from '#lib/types/chat.ts';
import { chatAuthorsNote, chatPresetValues } from '#lib/types/chat.ts';
import { activeSteeringNotes, resolveSteeringForPrompt, steeringTargetForChat } from '#lib/types/steering.ts';
import type { PromptPreset } from '#lib/types/database.ts';
import type { Lorebook, LorebookTrace, LorebookTrigger } from '#lib/lorebook/types.ts';
import { resolveLorebookLinks } from '#lib/lorebook/types.ts';
import type { MemoryScene } from '#shared/memory-scenes.ts';
import { characterNoteVersionId } from '#shared/character-authors-note.ts';
import { db } from '#lib/services/database.ts';
import { presetService } from '#lib/services/presets.svelte.ts';
import { lorebookSettingsStore } from '#lib/lorebook/settings.svelte.ts';
import { regexRulesStore } from '#lib/stores/regex-rules.svelte.ts';
import { responseRules, type RegexRule } from '#lib/utils/regex-rules.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import {
	chatLorebookClaim,
	chatMutedLorebookClaim,
	chatPersonaClaim,
	chatPersonaVersionClaim,
	chatPreset,
	resolvePersonaId,
	resolvePersonaVersion,
	resolvePromptTarget,
	toPromptCharacter
} from './chat-setup';
import { assemblePrompt, type PromptRecall } from './prompt-assembly';
import { withTokenizers } from '#lib/tokenizer/loader.ts';

export interface PromptBuildContext {
	chatId: string | null;
	/** Empty-composer sends require fresh steering and place it at the end of the history. */
	requireSteering?: boolean;
	chatMessages: Message[]; // Full chat path for history and last_message macros
	/** Fresh inputs already read by this action, never a persistent cache. */
	snapshot?: { chat: Chat; scenes: MemoryScene[] };
	/** Continue-in-place: the assistant turn being extended (see AssembleInput.continuation;
	 *  the instruction that follows it comes from the preset). `chatMessages` then carries
	 *  the path up to that turn's parent, the same prompt that would regenerate it. */
	continuation?: Message;
	/** Which generation this is, for lorebook entries limited to some kinds. Defaults to a send. */
	lorebookTrigger?: LorebookTrigger;
	/** Who this prompt is being built FOR: model, token budget, and post-processing all
	 *  resolve from this target's connection, so an Opening Scene pinned to its own
	 *  connection is assembled in that connection's terms, not primary's.
	 *  Defaults to the primary chat send. */
	target?: CallTarget;
}

/** A built prompt: what goes on the wire, and the lorebook scan that shaped it. */
export interface BuiltPrompt {
	messages: LLMMessage[];
	/** The connection this prompt was assembled for, and the one it must be sent on. Carried
	 *  out rather than re-derived by each caller, so the review dialog names the model the
	 *  budget was counted against. */
	target: CallTarget;
	/** Stored on the turn this prompt produces, so the reply can say afterwards which entries
	 *  were in it and why. The scan happens once, inside assembly, so this is the record of
	 *  what was actually sent rather than a second guess at it. */
	lorebook: LorebookTrace;
	/** Continue builds only: the extended turn's text as the model receives it, the anchor
	 *  the join trims restatements against (see PromptAssembly.continuationSent). */
	continuationSent?: string;
	/** The 'once' steering notes this prompt actually resolved. The ids ride the request so
	 *  the turn's commit spends exactly what rode it, and the texts stay here for the chat's
	 *  reuse list, which is per-chat state the server does not author (architecture/engines.md). */
	oneShotSteering: { id: string; text: string }[];
	/** 'response'-scope regex rules in force for this chat, for the commit to apply. */
	responseRules?: RegexRule[];
}

/**
 * Build prompt messages for the real generation path. Sources the inputs from the db /
 * preset service, then defers to the shared assembler.
 */
export async function buildPromptMessages(context: PromptBuildContext): Promise<BuiltPrompt> {
	const { chatId, chatMessages } = context;

	await presetService.initialize();

	// Resolve the chat's bound character, the persona it plays as, and that character's
	// lorebook + the claimed preset's own control values for macro expansion.
	if (context.snapshot && context.snapshot.chat.id !== chatId) throw new Error('Prompt snapshot belongs to another chat');
	const chat = context.snapshot?.chat ?? (chatId ? await db.getChat(chatId) : null);
	// The preset this story is built from: its own claim while it resolves, else the app's
	// active one, effective either way. Read after the chat, since the chat is what answers it.
	const preset: PromptPreset | null = chatPreset(chat);
	const recallRead: Promise<PromptRecall> = context.snapshot
		? Promise.resolve({ text: null, archivedIds: new Set<string>(), scenes: context.snapshot.scenes })
		: chatId ? db.getMemoryScenes(chatId).then(scenes => ({ text: null, archivedIds: new Set<string>(), scenes }))
			: Promise.resolve({ text: null, archivedIds: new Set<string>() });
	// These sources are independent once the chat/preset is known. Keep each read fresh
	// while paying one network round instead of waiting on them one after another.
	const personaClaim = chatPersonaClaim(chat);
	const personaVersionClaim = chatPersonaVersionClaim(chat);
	const libraryRead = chat ? db.getAllLibraryEntries() : Promise.resolve([]);
	const personaVersionsRead = personaVersionClaim && personaClaim
		? db.getCharacterVersion(personaVersionClaim).then(row => row ? [row] : [])
		: libraryRead.then(entries => entries.some(entry => entry.id === personaClaim && entry.type === 'persona' && entry.activeVersionId)
			? db.getCharacterVersionsByEntry(personaClaim!) : []);
	const characterVersionRead = chat?.characterId && chat.characterVersionId
		? db.getCharacterVersion(chat.characterVersionId)
		: libraryRead.then(entries => {
			const entry = entries.find(row => row.id === chat?.characterId && row.type === 'character');
			return entry?.activeVersionId ? db.getCharacterVersion(entry.activeVersionId) : null;
		});
	const [libraryEntries, allLorebooks, recall, steeringNotes, version, personaVersions, sideResults] = await Promise.all([
		libraryRead,
		db.getAllLorebooks(),
		recallRead,
		featurePromptsStore.steeringEnabled ? db.getAllSteeringNotes() : Promise.resolve([]),
		characterVersionRead,
		personaVersionsRead,
		chatId ? db.getSidePromptResults(chatId) : Promise.resolve([])
	]);
	const customFields = chatPresetValues(chat, preset?.id ?? null);
	let character = chat?.characterId
		? libraryEntries.find((entry) => entry.id === chat.characterId && entry.type === 'character') ?? null
		: null;

	// A pinned chat plays against its pinned variant's row, always: the library's
	// active version has no say here, so a chat's prompt never shifts because the user
	// switched variants somewhere else. A missing row means the pin dangles: surface
	// it, never silently fall back to a different variant of the character.
	if (character && chat?.characterVersionId) {
		if (!version || version.entryId !== character.id) {
			throw new Error(
				`This chat is pinned to a character version that no longer exists. Repin it from the version menu.`
			);
		}
		character = { ...character, data: version.data };
	}
	const personaId = resolvePersonaId(personaClaim, libraryEntries);
	if (chat?.characterId && !personaId) {
		throw new Error('Choose a persona for this conversation before generating a reply.');
	}
	const persona = personaId
		? libraryEntries.find((entry) => entry.id === personaId && entry.type === 'persona') ?? null
		: null;
	if (persona && personaVersionClaim && !personaVersions.some(row => row.id === personaVersionClaim && row.entryId === persona.id)) {
		throw new Error('Choose another persona version for this conversation before generating a reply.');
	}
	const personaEntry = persona ? resolvePersonaVersion(persona, personaVersionClaim, personaVersions) : null;

	// Active lorebooks = every book switched into every chat, then those linked by the bound
	// character and the active persona, then the ones this chat attached for itself, resolved
	// IN LINK ORDER (deduped). The two reactive token meters run the same resolver over the
	// store's books (lorebookStore.booksForChat), so the meter can never render a different
	// block than is sent. Generation reads the books fresh instead of trusting the store.
	// Always asked, even with nothing linked: a book switched into every chat reaches this
	// prompt through no id at all, so a short-circuit on an empty link list would drop it.
	const lorebooks: Lorebook[] = resolveLorebookLinks(allLorebooks, {
		cards: [...(character?.data.lorebookIds ?? []), ...(personaEntry?.data.lorebookIds ?? [])],
		chat: chatLorebookClaim(chat),
		muted: chatMutedLorebookClaim(chat)
	});

	// Steering: guidance that never becomes a chat row (see AssembleInput.steering). Notes
	// are read FRESH from the db rather than the store's cache (the same doctrine as the
	// lorebooks above) and resolved through the shared pure resolver, so the chat meter
	// (which resolves the store's copy) can never price a different stack than this sends.
	// assemblePrompt alone decides placement and pricing; this is only the gate and the
	// scope match.
	const steeringTarget = steeringTargetForChat(chat);
	const resolvedSteering = resolveSteeringForPrompt(
		steeringNotes,
		steeringTarget,
		featurePromptsStore.steeringDefaults
	);
	if (context.requireSteering && !resolvedSteering.length) {
		throw new Error('Add or enable steering before sending an empty message.');
	}
	// The one-shots by id, from the same rows and the same gate as the stack above, because
	// what a turn spends must be what a turn sent. The pure resolver deliberately drops ids
	// (assembly has no use for them), so the set is taken again rather than threaded through it.
	const oneShotSteering = activeSteeringNotes(steeringNotes, steeringTarget)
		.filter((note) => note.mode === 'once')
		.map((note) => ({ id: note.id, text: note.text }));

	// Model, budget and prompt shape all come off this one resolution, the same one the
	// composer's meter runs, so the price on screen is the price of the request.
	const promptTarget = resolvePromptTarget(chat, context.target ?? 'primary');

	const regexRules = regexRulesStore.effectiveFor(preset, character?.identity.regexRules);
	const { messages, lorebook, continuationSent } = await withTokenizers(() => assemblePrompt({
		authorsNote: chatAuthorsNote(chat),
		// Read against the turns this request carries, so a regenerated reply never sees an
		// answer built from the response it replaces. A continued turn still counts.
		sidePrompts: sideMacroValues(featurePromptsStore.sidePrompts, sideResults,
			context.continuation ? [...chatMessages, context.continuation] : chatMessages),
		characterAuthorsNote: characterNoteVersionId(character, chat?.characterVersionId)
			? (version?.entryId === character?.id ? version?.characterAuthorsNote : undefined)
			: character?.characterAuthorsNote,
		preset,
		resolvedCharacters: character ? [toPromptCharacter(character)!] : [],
		resolvedPersona: toPromptCharacter(personaEntry),
		lorebooks,
		lorebookSettings: lorebookSettingsStore.settings,
		lorebookTrigger: context.lorebookTrigger,
		controls: preset?.controls ?? [],
		customFields,
		chatMessages,
		recall,
		model: promptTarget.model,
		postProcessing: promptTarget.postProcessing,
		contextBudget: promptTarget.contextBudget,
		regexRules,
		continuation: context.continuation,
		steering: resolvedSteering.length
			? {
				notes: resolvedSteering, wrapper: featurePromptsStore.promptFor('steeringWrapper'),
				atHistoryEnd: context.requireSteering
			}
			: undefined
	}));

	return { messages, target: promptTarget.target, lorebook, continuationSent, oneShotSteering, responseRules: responseRules(regexRules) };
}
