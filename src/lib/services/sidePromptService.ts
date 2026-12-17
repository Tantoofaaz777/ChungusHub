/**
 * The Side Prompts request: the reader's own prompt as the system message, the chosen turns
 * as the source, their text alone with no speaker or range headers. The roleplay preset, lorebooks, author's notes and saved memories play no
 * part; macros written in the prompt are the only way anything else gets in.
 */
import type { LLMMessage } from '#lib/types/llm.ts';
import type { Message } from '#lib/types/chat.ts';
import { applyContextIfs, expandPromptSelfRefs, resolveMacroValues, substitute, type MacroContext } from '#lib/macros.ts';

/** What `{{previous}}` says before a prompt has answered anything on this branch. */
export const NO_PREVIOUS_RESULT = '(none yet)';

export interface SidePromptRequest {
	template: string;
	/** The turns to read, oldest first. */
	turns: Message[];
	previous: string;
	context: MacroContext;
}

export function buildSidePromptMessages(request: SidePromptRequest): LLMMessage[] {
	const { template, turns, previous, context } = request;
	// `previous` is a call-site key, like {{draft}}: it exists in this template alone.
	const authored = applyContextIfs(template, context);
	const instruction = substitute(authored, {
		...resolveMacroValues(authored, context),
		previous: previous.trim() || NO_PREVIOUS_RESULT
	});
	const transcript = turns
		.map((turn) => expandPromptSelfRefs(turn.content, context))
		.filter((text) => text.trim())
		.join('\n\n');
	return [
		{ role: 'system', content: instruction },
		{ role: 'user', content: transcript }
	];
}
