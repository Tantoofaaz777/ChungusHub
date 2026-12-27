/**
 * Composer Transform Service
 * Runs the user's composer draft through an LLM for on-demand rewrites: Spellcheck
 * (fix spelling/grammar/punctuation/flow while preserving voice) and Impersonate (expand
 * a short draft into a full message from the user's persona's perspective).
 * Both ride their own engine connection and that connection's generation settings,
 * so the two can sit on different models. Split in two on purpose (a pure build-prompt
 * function, then a run function), so the exact messages a real run would send can be
 * inspected without making the call, which is what `TransformPanel` prices its
 * before-you-press estimate off. The message SHAPE (Impersonate's role-swapped history,
 * post-processing) lives in the pure utils/composer-transforms; this file resolves the
 * live inputs it needs.
 *
 * No UI, no store writes, no persistence here: the result only ever reaches the draft
 * through `TransformPanel`'s approve/reject. The one thing this file waits on a person for
 * is the prompt hold, and that is a gate on the request rather than a surface of its own.
 */

import type { LLMMessage } from '#lib/types/llm.ts';
import type { Message } from '#lib/types/chat.ts';
import { llmService } from '#lib/services/llm/provider.ts';
import { featurePromptsStore } from '#lib/stores/featurePrompts.svelte.ts';
import { promptHoldStore } from '#lib/stores/promptHold.svelte.ts';
import { applyContextIfs, resolveMacroValues, substitute } from '#lib/macros.ts';
import { buildLiveMacroContext } from '#lib/utils/live-macro-context.ts';
import { shapeComposerTransform } from '#lib/utils/composer-transforms.ts';
import { withTokenizers } from '#lib/tokenizer/loader.ts';

export interface ComposerTransformParams {
	kind: 'spellcheck' | 'impersonate';
	draft: string;
	chatMessages: Message[];
	signal?: AbortSignal;
	onToken?: (text: string) => void;
	onThinkingToken?: (text: string) => void;
}

/** Exported so the panel's cost estimate is counted off the exact messages a real run
 *  would send, and the two can never drift. */
export function buildComposerTransformPrompt(params: ComposerTransformParams): LLMMessage[] {
	const { kind, draft, chatMessages } = params;

	const template = featurePromptsStore.promptFor(kind);
	// Global engine macros first ({{char}}/{{user}}/etc. from live story state), the flow's
	// own draft value on top, the same two-phase idiom the opening scene uses
	// for {{idea}}. This is an ad-hoc flow value, not a registered engine macro.
	// Impersonate reads only history and live identities: the roleplay preset and its
	// controls/lorebooks must not influence this engine's independent prompt.
	// Spellcheck keeps its existing macro context under the plain send's terms.
	const ctx = buildLiveMacroContext({
		chatMessages,
		templates: [template],
		target: { engine: kind },
		historyOnly: kind === 'impersonate'
	});
	const authored = applyContextIfs(template, ctx);
	const filled = substitute(authored, {
		...resolveMacroValues(authored, ctx),
		draft
	});

	// The shape (Impersonate's role-swapped history + final-user-turn template, and the
	// engine connection's own post-processing) is the pure module's business; the live
	// names carry the same fallbacks as prompt-assembly.toInjectedMessage.
	return shapeComposerTransform({
		kind,
		filled,
		chatMessages: ctx.chatMessages ?? [],
		charName: ctx.resolvedCharacters?.[0]?.name || 'Narrator',
		userName: ctx.resolvedPersona?.name || 'User',
		userPronouns: ctx.resolvedPersona ? ctx.resolvedPersona.pronouns ?? {} : undefined,
		postProcessing: {
			mode: llmService.getPromptPostProcessing({ engine: kind }),
			placeholder: llmService.getPromptPlaceholder({ engine: kind })
		}
	});
}

/** The rewrite, or null when the reader cancelled this kind's prompt hold: nothing was spent
 *  and the panel goes back to where its press came from. */
export async function runComposerTransform(opts: ComposerTransformParams): Promise<string | null> {
	const { kind, draft, signal } = opts;

	// Fail loud at the top, same style as generateOpeningScene's disabled-guard
	// (messages.svelte.ts): the composer UI hides the trigger when its engine is off, so
	// reaching here with the flag off means something called in anyway.
	if (kind === 'spellcheck' && !featurePromptsStore.spellcheckEnabled) {
		throw new Error('Spellcheck is turned off in Settings → Engines');
	}
	if (kind === 'impersonate' && !featurePromptsStore.impersonateEnabled) {
		throw new Error('Impersonate is turned off in Settings → Engines');
	}
	if (!draft.trim()) throw new Error('Cannot transform an empty draft');

	const messages = await withTokenizers(() => buildComposerTransformPrompt(opts));
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

	// The hold, when this gate is armed: what the reader approves is what goes out. It sits
	// here rather than in the panel so the request cannot be built twice, once to review and
	// once to send. Nothing has been spent at this point, which is what makes a cancel free.
	const approved = await promptHoldStore.review(kind, messages, { engine: kind });
	if (!approved) return null;

	// Unlike a background sidecar, these transforms are user-triggered foreground actions
	// the caller is actively waiting on, so errors (including AbortError) PROPAGATE: no
	// catch-and-null here. The approve/reject dialog renders them.
	const result = await llmService.complete({ engine: kind }, {
		messages: approved, source: kind, signal,
		onToken: opts.onToken, onThinkingToken: opts.onThinkingToken
	});

	const text = result.content.trim();
	if (!text) throw new Error('The transform returned an empty result');
	return text;
}
