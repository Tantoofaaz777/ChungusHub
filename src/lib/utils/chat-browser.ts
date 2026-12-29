import type { Chat, ChatListStats } from '#lib/types/chat.ts';
import { buildSearchRegex } from './chat-search';

export type SortKey = 'activity' | 'created' | 'messages' | 'title';
export type SortDir = 'asc' | 'desc';
export type FilterMode = 'all' | 'favorites' | 'duplicates';

export const SORT_OPTIONS: { key: SortKey; label: string; defaultDir: SortDir }[] = [
	{ key: 'activity', label: 'Last activity', defaultDir: 'desc' },
	{ key: 'created', label: 'Date created', defaultDir: 'desc' },
	{ key: 'messages', label: 'Message count', defaultDir: 'desc' },
	{ key: 'title', label: 'Title', defaultDir: 'asc' }
];

/** Count only live chats: a deleted twin must stop keeping the survivor in the filter. */
export function chatTwinCounts(chats: Chat[], groups: Record<string, string>): Record<string, number> {
	const sizes = new Map<string, number>();
	for (const chat of chats) {
		const group = groups[chat.id];
		if (group !== undefined) sizes.set(group, (sizes.get(group) ?? 0) + 1);
	}
	return Object.fromEntries(chats.flatMap((chat) => {
		const group = groups[chat.id];
		return group !== undefined ? [[chat.id, sizes.get(group)!]] : [];
	}));
}

export function chatActivityAt(chat: Chat, stats: Record<string, ChatListStats>): number {
	return stats[chat.id]?.lastAt ?? chat.updatedAt;
}

/** One card of Home's grid: a character, and the chats there are with them. */
export interface CharacterChats<M> {
	member: M | null;
	chats: Chat[];
}

/**
 * Home's grid. A character stands where its first chat would stand in the list, so favorites
 * lead and the sort means the same in both, except under Title and Message count, which rank
 * the character itself: by name, and by everything said with them. The search reads names, and
 * the favorites filter picks characters without trimming their chats.
 */
export function groupChatsByCharacter<M extends { libraryEntryId: string; name: string }>(
	chats: Chat[],
	memberOf: (chatId: string) => M | null,
	options: {
		query: string;
		favoritesOnly: boolean;
		sort: SortKey;
		direction: SortDir;
		stats: Record<string, ChatListStats>;
	}
): CharacterChats<M>[] {
	const ordered = filterAndSortChats(chats, {
		query: '', filter: 'all', sort: options.sort, direction: options.direction, stats: options.stats, twins: {}
	});
	const byCharacter = new Map<string, CharacterChats<M>>();
	for (const chat of ordered) {
		const member = memberOf(chat.id);
		const key = member?.libraryEntryId ?? '';
		const group = byCharacter.get(key);
		if (group) group.chats.push(chat);
		else byCharacter.set(key, { member, chats: [chat] });
	}
	const matcher = buildSearchRegex(options.query.trim(), { matchCase: false, wholeWord: false });
	const groups = [...byCharacter.values()].filter((group) => {
		if (options.favoritesOnly && !group.chats.some((chat) => chat.isFavorite)) return false;
		if (!matcher) return true;
		matcher.lastIndex = 0;
		return matcher.test(group.member?.name ?? '');
	});
	if (options.sort !== 'title' && options.sort !== 'messages') return groups;

	const direction = options.direction === 'asc' ? 1 : -1;
	const favorite = (group: CharacterChats<M>) => (group.chats.some((chat) => chat.isFavorite) ? 1 : 0);
	const said = (group: CharacterChats<M>) =>
		group.chats.reduce((total, chat) => total + (options.stats[chat.id]?.path ?? 0), 0);
	return groups.sort((a, b) => {
		const pinned = options.favoritesOnly ? 0 : favorite(b) - favorite(a);
		if (pinned !== 0) return pinned;
		return direction * (options.sort === 'title'
			? (a.member?.name ?? '').localeCompare(b.member?.name ?? '')
			: said(a) - said(b));
	});
}

/** Shared by the welcome list and the full browser; message hits are opt-in. */
export function filterAndSortChats(
	chats: Chat[],
	options: {
		query: string;
		filter: FilterMode;
		sort: SortKey;
		direction: SortDir;
		stats: Record<string, ChatListStats>;
		twins: Record<string, number>;
		messageHits?: Record<string, unknown>;
	}
): Chat[] {
	const matcher = buildSearchRegex(options.query.trim(), { matchCase: false, wholeWord: false });
	const list = chats.filter((chat) => {
		if (options.filter === 'favorites' && !chat.isFavorite) return false;
		if (options.filter === 'duplicates' && (options.twins[chat.id] ?? 0) < 2) return false;
		if (!matcher) return true;
		matcher.lastIndex = 0;
		return matcher.test(chat.title) || !!options.messageHits?.[chat.id];
	});
	const direction = options.direction === 'asc' ? 1 : -1;
	list.sort((a, b) => {
		let comparison: number;
		switch (options.sort) {
			case 'created': comparison = a.createdAt - b.createdAt; break;
			case 'messages': comparison = (options.stats[a.id]?.path ?? 0) - (options.stats[b.id]?.path ?? 0); break;
			case 'title': comparison = a.title.localeCompare(b.title); break;
			default: comparison = chatActivityAt(a, options.stats) - chatActivityAt(b, options.stats);
		}
		return comparison !== 0 ? comparison * direction : chatActivityAt(b, options.stats) - chatActivityAt(a, options.stats);
	});
	return options.filter === 'favorites'
		? list
		: [...list.filter((chat) => chat.isFavorite), ...list.filter((chat) => !chat.isFavorite)];
}
