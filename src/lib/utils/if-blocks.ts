/**
 * `{{if::{{toggle}} = 1}} … {{else}} … {{/if}}`: conditional blocks in preset item text,
 * driven by the preset's toggle controls.
 *
 * Runs on the authored template BEFORE any macro is resolved, so the condition's inner
 * `{{toggle}}` is read as state and never substituted. Anything the reader cannot evaluate
 * (an unknown name, a value other than 0/1, a tag with no partner) stays literal, so a
 * mistake shows up in the prompt instead of silently dropping text.
 */

import type { PromptControl } from '#lib/types/database.ts';
import { getControlValue } from '#lib/utils/prompt-controls.ts';
import { stripMacroComments } from '#shared/macro-comments.ts';

/** A toggle's current state by macro name; undefined when no toggle answers to it. */
export type ToggleState = (name: string) => boolean | undefined;

export function toggleStates(
	controls: readonly PromptControl[] | undefined,
	customFields: Record<string, unknown> | undefined
): ToggleState {
	return (name) => {
		const control = controls?.find((c) => c.macro === name);
		if (control?.type !== 'toggle') return undefined;
		return getControlValue(control, customFields?.[name]) as boolean;
	};
}

/** The opening tag's condition may hold one layer of braces: the macro it tests. */
const TAG_SOURCE = String.raw`\{\{\s*if::((?:\{\{[^{}]*\}\}|[^{}])*)\}\}|\{\{\s*(else)\s*\}\}|\{\{\s*(\/if)\s*\}\}`;
const CONDITION = /^\s*\{\{\s*(\w+)\s*\}\}\s*=\s*([01])\s*$/;

interface Tag {
	start: number;
	end: number;
}

interface Block {
	open: Tag;
	condition: string;
	otherwise?: Tag;
	close: Tag;
	then: Node[];
	else: Node[];
}

type Node = Tag | Block;

interface Parsed {
	nodes: Node[];
	/** Tags with no partner: they stay literal. */
	unmatched: string[];
}

function parse(text: string): Parsed {
	// Comments are masked, never removed, so offsets still point into the authored text.
	const masked = stripMacroComments(text, 'mask');
	const root: Node[] = [];
	const unmatched: string[] = [];
	const stack: { open: Tag; condition: string; otherwise?: Tag; then: Node[]; else: Node[] }[] = [];
	const append = (node: Node) => {
		const frame = stack.at(-1);
		(frame ? (frame.otherwise ? frame.else : frame.then) : root).push(node);
	};

	for (const match of masked.matchAll(new RegExp(TAG_SOURCE, 'gi'))) {
		const tag = { start: match.index, end: match.index + match[0].length };
		const [, condition, isElse, isClose] = match;
		if (condition !== undefined) {
			stack.push({ open: tag, condition, then: [], else: [] });
		} else if (isElse) {
			const frame = stack.at(-1);
			if (frame && !frame.otherwise) frame.otherwise = tag;
			else unmatched.push('{{else}}');
		} else if (isClose) {
			const frame = stack.pop();
			if (frame) append({ ...frame, close: tag });
			else unmatched.push('{{/if}}');
		}
	}

	// An unclosed `if` stays literal, but the complete blocks inside it still count.
	while (stack.length) {
		const frame = stack.pop()!;
		unmatched.push(text.slice(frame.open.start, frame.open.end));
		for (const node of [...frame.then, ...frame.else]) append(node);
	}
	root.sort((a, b) => startOf(a) - startOf(b));
	return { nodes: root, unmatched };
}

function startOf(node: Node): number {
	return 'open' in node ? node.open.start : node.start;
}

/** Why a condition cannot be evaluated, or the branch it picks. */
function evaluate(condition: string, state: ToggleState): boolean | undefined {
	const match = CONDITION.exec(condition);
	if (!match) return undefined;
	const value = state(match[1]);
	return value === undefined ? undefined : value === (match[2] === '1');
}

/** A tag alone on its line takes the whole line with it, so a block leaves no blank lines. */
function widen(text: string, tag: Tag): Tag {
	let start = tag.start;
	while (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--;
	if (start > 0 && text[start - 1] !== '\n') return tag;
	const rest = /^[ \t]*(\r?\n|$)/.exec(text.slice(tag.end));
	return rest ? { start, end: tag.end + rest[0].length } : tag;
}

/**
 * Keep the branch each toggle picks and drop the tags. Text with nothing to evaluate comes
 * back as the same string; otherwise the gaps left behind are tidied the way empty-block
 * pruning tidies its own.
 */
export function applyIfBlocks(text: string, state: ToggleState): string {
	if (!text.includes('{{')) return text;
	const { nodes } = parse(text);
	if (!nodes.length) return text;

	let changed = false;
	function render(children: Node[], from: number, to: number): string {
		let out = '';
		let pos = from;
		for (const node of children) {
			if (!('open' in node)) continue;
			const open = widen(text, node.open);
			const close = widen(text, node.close);
			const otherwise = node.otherwise && widen(text, node.otherwise);
			const thenEnd = otherwise ? otherwise.start : close.start;
			const picked = evaluate(node.condition, state);
			out += text.slice(pos, open.start);
			if (picked === undefined) {
				out += text.slice(open.start, open.end) + render(node.then, open.end, thenEnd);
				if (otherwise) out += text.slice(otherwise.start, otherwise.end) + render(node.else, otherwise.end, close.start);
				out += text.slice(close.start, close.end);
			} else {
				changed = true;
				if (picked) out += render(node.then, open.end, thenEnd);
				else if (otherwise) out += render(node.else, otherwise.end, close.start);
			}
			pos = close.end;
		}
		return out + text.slice(pos, to);
	}

	const out = render(nodes, 0, text.length);
	return changed ? out.replace(/(\r?\n){3,}/g, '\n\n').trim() : out;
}

/** A preset's items as this request places them, for checks that ask what the text references. */
export function resolveIfItems<T extends { content: string }>(items: readonly T[], state: ToggleState): T[] {
	return items.map((item) => ({ ...item, content: applyIfBlocks(item.content, state) }));
}

export interface IfBlockReport {
	/** Tags and conditions that will reach the model literally, as authored. */
	problems: string[];
	/** The text without its well-formed `if` tags, for checks that read the other macros. */
	rest: string;
}

/** What the Prompt Builder warns about. Toggle state does not matter here, only shape. */
export function inspectIfBlocks(text: string, isToggle: (name: string) => boolean): IfBlockReport {
	const { nodes, unmatched } = parse(text);
	const problems = [...unmatched];
	const consumed: Tag[] = [];
	const visit = (children: Node[]) => {
		for (const node of children) {
			if (!('open' in node)) continue;
			if (evaluate(node.condition, (name) => (isToggle(name) ? true : undefined)) === undefined) {
				problems.push(text.slice(node.open.start, node.open.end));
			}
			consumed.push(node.open, node.close, ...(node.otherwise ? [node.otherwise] : []));
			visit(node.then);
			visit(node.else);
		}
	};
	visit(nodes);
	let rest = text;
	for (const tag of consumed.sort((a, b) => b.start - a.start)) rest = rest.slice(0, tag.start) + rest.slice(tag.end);
	return { problems, rest };
}
