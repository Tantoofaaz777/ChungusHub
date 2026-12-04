/** The spans of complete slash comments. Inner macro braces belong to the outer comment. */
export function* macroCommentSpans(text: string): Generator<{ start: number; end: number }> {
	if (!text.includes('//')) return;
	let depth = 0;
	let start = 0;
	for (const match of text.matchAll(/\{\{\s*\/\/|\{\{|\}\}/g)) {
		const token = match[0];
		if (depth === 0) {
			if (!token.endsWith('//')) continue;
			start = match.index;
			depth = 1;
		} else if (token !== '}}') depth++;
		else if (--depth === 0) yield { start, end: match.index + token.length };
	}
}

/** Masking preserves offsets for callers that split or inspect the original template. */
export function stripMacroComments(text: string, mode: 'inline' | 'whole-lines' | 'mask' = 'inline'): string {
	let cursor = 0;
	let result = '';
	for (const { start, end } of macroCommentSpans(text)) {
		result += text.slice(cursor, start);
		cursor = end;
		if (mode === 'mask') result += ' '.repeat(end - start);
		if (mode === 'whole-lines') {
			const nextLine = text.indexOf('\n', end);
			const lineStart = result.lastIndexOf('\n') + 1;
			if (!result.slice(lineStart).trim() && !text.slice(end, nextLine === -1 ? text.length : nextLine).trim()) {
				result = result.slice(0, lineStart);
				cursor = nextLine === -1 ? text.length : nextLine + 1;
			}
		}
	}
	return result + text.slice(cursor);
}
