/**
 * The Side Prompts request: the reader's own prompt as the system message, the chosen turns
 * as the source. The roleplay preset, lorebooks, author's notes and saved memories play no
 * part; macros written in the prompt are the only way anything else gets in.
 */
import type { LLMMessage } from '#lib/types/llm.ts';
import type { Message } from '#lib/types/chat.ts';
import { expandPromptSelfRefs, resolveMacroValues, substitute, type MacroContext } from '#lib/macros.ts';

/** What `{{previous}}` says before a prompt has answered anything on this branch. */
export const NO_PREVIOUS_RESULT = '(none yet)';

export interface SidePromptRequest {
	template: string;
	/** The turns to read, oldest first. */
	turns: Message[];
	/** 1-based numbers of the range those turns came from. */
	from: number;
	to: number;
	previous: string;
	context: MacroContext;
}

export function buildSidePromptMessages(request: SidePromptRequest): LLMMessage[] {
	const { template, turns, from, to, previous, context } = request;
	const charName = context.resolvedCharacters?.[0]?.name || 'Narrator';
	const userName = context.resolvedPersona?.name || 'User';
	// `previous` is a call-site key, like {{draft}}: it exists in this template alone.
	const instruction = substitute(template, {
		...resolveMacroValues(template, context),
		previous: previous.trim() || NO_PREVIOUS_RESULT
	});
	const transcript = turns
		.map((turn) => `[${turn.role === 'assistant' ? charName : turn.role === 'user' ? userName : 'System'}]\n${expandPromptSelfRefs(turn.content, context)}`)
		.join('\n\n');
	return [
		{ role: 'system', content: instruction },
		{ role: 'user', content: `[Messages ${from}-${to}]\n\n${transcript}` }
	];
}
