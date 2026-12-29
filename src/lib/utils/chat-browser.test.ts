import { describe, expect, test } from 'bun:test';
import type { Chat, ChatListStats } from '#lib/types/chat.ts';
import { chatTwinCounts, filterAndSortChats, groupChatsByCharacter } from './chat-browser';

function chat(id: string, overrides: Partial<Chat> = {}): Chat {
	return {
		id, title: id, createdAt: 0, updatedAt: 0, rootMessageId: null,
		activeLeafId: null, canonLeafId: null, settings: null, characterId: null,
		characterVersionId: null, isFavorite: false, featureState: null, ...overrides
	};
}

const options = {
	query: '', filter: 'all', sort: 'activity', direction: 'desc',
	stats: {} as Record<string, ChatListStats>, twins: {} as Record<string, number>
} as const;
const ids = (chats: Chat[]) => chats.map((entry) => entry.id);

describe('shared chat browser', () => {
	test('search is literal, case insensitive, and resets the matcher between rows', () => {
		const chats = [chat('a', { title: '[LILA]' }), chat('b', { title: '[lila]' }), chat('c', { title: 'Lila' })];
		expect(ids(filterAndSortChats(chats, { ...options, query: ' [lila] ' }))).toEqual(['a', 'b']);
	});

	test('message hits are used only when supplied by the full browser', () => {
		const chats = [chat('a')];
		expect(filterAndSortChats(chats, { ...options, query: 'message text' })).toEqual([]);
		expect(ids(filterAndSortChats(chats, { ...options, query: 'message text', messageHits: { a: { hits: 1 } } }))).toEqual(['a']);
	});

	test('favorites stay first in either direction and the favorites filter excludes the rest', () => {
		const chats = [chat('a'), chat('b', { isFavorite: true }), chat('c')];
		expect(ids(filterAndSortChats(chats, { ...options, sort: 'title', direction: 'asc' }))).toEqual(['b', 'a', 'c']);
		expect(ids(filterAndSortChats(chats, { ...options, sort: 'title', direction: 'desc' }))).toEqual(['b', 'c', 'a']);
		expect(ids(filterAndSortChats(chats, { ...options, filter: 'favorites' }))).toEqual(['b']);
	});

	test('activity uses the active branch, with updatedAt as the empty-chat fallback', () => {
		const chats = [chat('a', { updatedAt: 90 }), chat('b', { updatedAt: 30 })];
		const stats = { a: { path: 2, total: 9, lastAt: 10 }, b: { path: 0, total: 0, lastAt: null } };
		expect(ids(filterAndSortChats(chats, { ...options, stats }))).toEqual(['b', 'a']);
	});

	test('sorts creation dates and branch message counts, breaking ties with activity', () => {
		const chats = [chat('a', { createdAt: 10, updatedAt: 10 }), chat('b', { createdAt: 20, updatedAt: 20 }), chat('c', { updatedAt: 30 })];
		const stats = { a: { path: 2, total: 50, lastAt: 10 }, b: { path: 3, total: 3, lastAt: 20 }, c: { path: 2, total: 2, lastAt: 30 } };
		expect(ids(filterAndSortChats(chats, { ...options, sort: 'created', direction: 'asc' }))).toEqual(['c', 'a', 'b']);
		expect(ids(filterAndSortChats(chats, { ...options, sort: 'messages', stats }))).toEqual(['b', 'c', 'a']);
	});

	test('identical-chat filtering ignores stale deleted partners, but counts twins outside a scope', () => {
		const chats = [chat('a'), chat('b'), chat('c')];
		const twins = chatTwinCounts(chats, { a: 'pair', b: 'pair', c: 'single', deleted: 'single' });
		expect(twins).toEqual({ a: 2, b: 2, c: 1 });
		expect(ids(filterAndSortChats(chats, { ...options, filter: 'duplicates', twins }))).toEqual(['a', 'b']);
		expect(ids(filterAndSortChats([chats[0]], { ...options, filter: 'duplicates', twins }))).toEqual(['a']);
	});

	test('combining query and filters does not mutate the source list', () => {
		const chats = [chat('z', { isFavorite: true }), chat('a'), chat('b')];
		expect(filterAndSortChats(chats, { ...options, query: 'a', filter: 'favorites' })).toEqual([]);
		filterAndSortChats(chats, { ...options, sort: 'title', direction: 'asc' });
		expect(ids(chats)).toEqual(['z', 'a', 'b']);
	});
});

describe('characters grid', () => {
	const names: Record<string, string> = { mira: 'Mira', lila: 'Lila', ana: 'Ana' };
	const memberOf = (chatId: string) => {
		const id = chatId.split('-')[0];
		return names[id] ? { libraryEntryId: id, name: names[id] } : null;
	};
	const base = { query: '', favoritesOnly: false, sort: 'activity', direction: 'desc', stats: {} as Record<string, ChatListStats> } as const;
	const chats = [
		chat('mira-1', { updatedAt: 10 }),
		chat('lila-1', { updatedAt: 40 }),
		chat('lila-2', { updatedAt: 20 }),
		chat('ana-1', { updatedAt: 30 }),
		chat('gone-1', { updatedAt: 5 })
	];
	const keys = (groups: ReturnType<typeof groupChatsByCharacter<{ libraryEntryId: string; name: string }>>) =>
		groups.map((group) => group.member?.libraryEntryId ?? '');

	test('one card per character, in the order of their latest chat, keeping every chat', () => {
		const groups = groupChatsByCharacter(chats, memberOf, base);
		expect(keys(groups)).toEqual(['lila', 'ana', 'mira', '']);
		expect(ids(groups[0].chats)).toEqual(['lila-1', 'lila-2']);
	});

	test('the search reads character names', () => {
		expect(keys(groupChatsByCharacter(chats, memberOf, { ...base, query: 'LI' }))).toEqual(['lila']);
	});

	test('a favorited chat leads with its character, and the favorites filter keeps their other chats', () => {
		const starred = [...chats, chat('mira-2', { updatedAt: 1, isFavorite: true })];
		expect(keys(groupChatsByCharacter(starred, memberOf, base))[0]).toBe('mira');
		const only = groupChatsByCharacter(starred, memberOf, { ...base, favoritesOnly: true });
		expect(keys(only)).toEqual(['mira']);
		expect(ids(only[0].chats)).toEqual(['mira-2', 'mira-1']);
	});

	test('title ranks by name and message count by everything said with the character', () => {
		expect(keys(groupChatsByCharacter(chats, memberOf, { ...base, sort: 'title', direction: 'asc' }))).toEqual(['', 'ana', 'lila', 'mira']);
		const stats = Object.fromEntries(Object.entries({ 'mira-1': 9, 'lila-1': 6, 'lila-2': 5, 'ana-1': 1 })
			.map(([id, path]) => [id, { path, total: path, lastAt: null }]));
		expect(keys(groupChatsByCharacter(chats, memberOf, { ...base, sort: 'messages', stats }))).toEqual(['lila', 'mira', 'ana', '']);
	});
});
