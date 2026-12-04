import { stripMacroComments } from './macro-comments';

/** Private app state for a character or one saved version. Kept out of card exports. */
export interface CharacterAuthorsNote {
	text: string;
	enabled: boolean;
	position: 'replace' | 'before' | 'after';
}

export function normalizeCharacterAuthorsNote(raw: unknown): CharacterAuthorsNote {
	const note = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	return {
		text: typeof note.text === 'string' ? note.text : '',
		enabled: note.enabled === true,
		position: note.position === 'before' || note.position === 'after' ? note.position : 'replace'
	};
}

export function characterNoteVersionId(
	character: { activeVersionId?: string } | null | undefined, pinnedVersionId?: string | null
): string | null {
	return pinnedVersionId ?? character?.activeVersionId ?? null;
}

function notePromptText(text: string): string {
	const cleaned = stripMacroComments(text, 'whole-lines');
	return cleaned.trim() ? cleaned : '';
}

/** Compose visible note text before macro expansion for both the prompt and composer indicator. */
export function resolveAuthorsNote(chatText: string | undefined, raw: unknown): string {
	const note = normalizeCharacterAuthorsNote(raw);
	if (note.enabled && note.position === 'replace') return notePromptText(note.text);
	const chat = notePromptText(chatText ?? '');
	if (!note.enabled) return chat;
	const character = notePromptText(note.text);
	const parts = note.position === 'before' ? [character, chat] : [chat, character];
	return parts.filter(Boolean).join('\n');
}
