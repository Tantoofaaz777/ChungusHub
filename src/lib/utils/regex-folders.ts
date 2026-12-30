/**
 * Folders for the reader's own regex rules: one level, purely organisational apart from their
 * switch. A rule's shape never changes. The folders and the order of the top level are kept
 * beside the flat rules array, and that array is always rewritten to read the way the screen
 * does, so the engine keeps running it top to bottom without knowing folders exist.
 */

import { parseRegexRulesImport, serializeRegexRules, type RegexRule } from '#lib/utils/regex-rules.ts';

export interface RegexFolder {
	id: string;
	name: string;
	/** Off stands every rule inside down, without touching the rules' own switches. */
	enabled: boolean;
	collapsed: boolean;
	ruleIds: string[];
}

/** One row of the top level: a loose rule, or a folder with its rules. */
export type RegexEntry =
	| { id: string; kind: 'rule'; rule: RegexRule }
	| { id: string; kind: 'folder'; folder: RegexFolder; rules: RegexRule[] };

export interface RegexArrangement {
	rules: RegexRule[];
	folders: RegexFolder[];
	/** Ids of the top level, loose rules and folders together. */
	order: string[];
}

export function createRegexFolder(name = 'New folder'): RegexFolder {
	return { id: crypto.randomUUID(), name, enabled: true, collapsed: false, ruleIds: [] };
}

const strings = (raw: unknown): string[] =>
	Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];

export function normalizeRegexFolders(raw: unknown): RegexFolder[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((entry) => {
		if (!entry || typeof entry !== 'object') return [];
		const f = entry as Record<string, unknown>;
		if (typeof f.id !== 'string' || !f.id) return [];
		return [{
			id: f.id,
			name: typeof f.name === 'string' && f.name.trim() ? f.name.trim() : 'Untitled folder',
			enabled: f.enabled !== false,
			collapsed: f.collapsed === true,
			ruleIds: strings(f.ruleIds)
		}];
	});
}

export const normalizeRegexOrder = strings;

/**
 * The top level as it is shown. Never loses a rule or a folder: whatever `order` does not name
 * goes to the end, a rule claimed twice stays in the first place that claims it, and an id that
 * no longer exists is ignored.
 */
export function buildRegexLayout({ rules, folders, order }: RegexArrangement): RegexEntry[] {
	const loose = new Map(rules.map((rule) => [rule.id, rule]));
	const filled = new Map<string, RegexEntry>();
	for (const folder of folders) {
		const inside: RegexRule[] = [];
		for (const id of folder.ruleIds) {
			const rule = loose.get(id);
			if (!rule) continue;
			loose.delete(id);
			inside.push(rule);
		}
		filled.set(folder.id, { id: folder.id, kind: 'folder', folder, rules: inside });
	}

	const entries: RegexEntry[] = [];
	const take = (id: string) => {
		const folder = filled.get(id);
		const rule = loose.get(id);
		if (folder) entries.push(folder);
		else if (rule) entries.push({ id, kind: 'rule', rule });
		filled.delete(id);
		loose.delete(id);
	};
	for (const id of order) take(id);
	for (const id of [...filled.keys(), ...loose.keys()]) take(id);
	return entries;
}

/** The other direction: what gets stored for a layout. */
export function flattenRegexLayout(entries: RegexEntry[]): RegexArrangement {
	return {
		rules: entries.flatMap((e) => (e.kind === 'rule' ? [e.rule] : e.rules)),
		folders: entries.flatMap((e) =>
			e.kind === 'folder' ? [{ ...e.folder, ruleIds: e.rules.map((r) => r.id) }] : []
		),
		order: entries.map((e) => e.id)
	};
}

/**
 * The rules as they run: those in a switched-off folder read as off. Returns the input array
 * itself when no folder changes anything, for the meters that recompute on every change.
 */
export function rulesInFolders(rules: RegexRule[], folders: RegexFolder[]): RegexRule[] {
	const off = new Set(folders.filter((f) => !f.enabled).flatMap((f) => f.ruleIds));
	if (!rules.some((r) => r.enabled && off.has(r.id))) return rules;
	return rules.map((r) => (r.enabled && off.has(r.id) ? { ...r, enabled: false } : r));
}

/**
 * The export file: the usual rules export, plus the folders when there are any. A reader that
 * knows nothing of folders still finds every rule, in running order.
 */
export function serializeRegexExport({ rules, folders, order }: RegexArrangement): string {
	const json = serializeRegexRules(rules);
	if (folders.length === 0) return json;
	return JSON.stringify({ ...JSON.parse(json), folders, order }, null, 2);
}

/**
 * Read anything `parseRegexRulesImport` reads, keeping the folders of a file that has them.
 * Rules and folders get fresh ids, and the folders are re-pointed at them.
 */
export function parseRegexImport(json: string): RegexArrangement {
	const parsed = parseRegexRulesImport(json);
	const data = JSON.parse(json) as { rules?: unknown; folders?: unknown; order?: unknown } | null;
	const folders = normalizeRegexFolders(data?.folders);
	if (folders.length === 0 || !Array.isArray(data?.rules)) return { rules: parsed, folders: [], order: [] };

	// One entry at a time, so each new id is matched to its own old one even if some are skipped.
	const fresh = new Map<string, string>();
	const rules: RegexRule[] = [];
	for (const raw of data.rules) {
		let rule: RegexRule;
		try {
			[rule] = parseRegexRulesImport(JSON.stringify([raw]));
		} catch {
			continue;
		}
		const old = (raw as { id?: unknown }).id;
		if (typeof old === 'string') fresh.set(old, rule.id);
		rules.push(rule);
	}
	const renamed = folders.map((folder) => {
		const id = crypto.randomUUID();
		fresh.set(folder.id, id);
		return { ...folder, id, ruleIds: folder.ruleIds.flatMap((r) => fresh.get(r) ?? []) };
	});
	return { rules, folders: renamed, order: normalizeRegexOrder(data.order).flatMap((id) => fresh.get(id) ?? []) };
}
