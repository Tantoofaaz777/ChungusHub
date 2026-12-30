import { readSetting, writeSetting, registerSettingsReload, reloadSettings } from '#lib/services/syncedSetting.ts';
import type { PromptPreset } from '#lib/types/database.ts';
import { DebouncedWriter } from '#lib/utils/debounced-write.ts';
import {
	applyRegexRules,
	carriedRuleEnabled,
	createRegexRule,
	defaultRegexRules,
	normalizeCarriedOverrides,
	normalizeRegexRules,
	rulesForChat,
	type RegexRule
} from '#lib/utils/regex-rules.ts';
import {
	buildRegexLayout,
	createRegexFolder,
	flattenRegexLayout,
	normalizeRegexFolders,
	normalizeRegexOrder,
	rulesInFolders,
	type RegexArrangement,
	type RegexEntry,
	type RegexFolder
} from '#lib/utils/regex-folders.ts';

const SETTINGS_KEY = 'regexRules';
const SAVE_DEBOUNCE_MS = 400;

interface RegexRulesBlob {
	rules: RegexRule[];
	/** The reader's folders and the order of the top level (utils/regex-folders.ts). */
	folders: RegexFolder[];
	order: string[];
	/** Where the reader disagrees with a preset about one of the rules it carries, by rule
	 *  id. **Sparse**: a rule nobody touched is absent and follows whatever the author
	 *  shipped, so a preset that improves a rule's default in its next version reaches
	 *  every reader who never had an opinion about it. Kept here, not in the preset: the
	 *  switch is the reader's, and writing it into the preset would turn a flick of it into
	 *  an unsaved edit of someone else's document. */
	carriedOverrides: Record<string, boolean>;
}

class RegexRulesStore {
	rules = $state<RegexRule[]>([]);
	carriedOverrides = $state<Record<string, boolean>>({});
	folders = $state<RegexFolder[]>([]);
	private order = $state<string[]>([]);
	// One blob, so one unnamed key. Editor keystrokes sit in its window; the writer
	// commits them rather than let a backgrounded tab lose them or replay them later
	// over a remote change.
	private writer = new DebouncedWriter(SAVE_DEBOUNCE_MS, () => this.write());

	async initialize(): Promise<void> {
		await this.load();
		registerSettingsReload(() => this.syncReload());
	}

	async syncReload(): Promise<void> {
		await this.load();
	}

	private async load(): Promise<void> {
		await this.writer.flush();
		await reloadSettings([SETTINGS_KEY], () => readSetting<Partial<RegexRulesBlob> | null>(SETTINGS_KEY, null), raw => {
			if (this.writer.pending()) return;
			this.rules = normalizeRegexRules(raw?.rules);
			this.carriedOverrides = normalizeCarriedOverrides(raw?.carriedOverrides);
			this.folders = normalizeRegexFolders(raw?.folders);
			this.order = normalizeRegexOrder(raw?.order);
		});
	}

	/** The rules a preset ships with, switched-off ones included: what the Regex page lists as
	 *  that preset's own group.
	 *
	 *  The preset is handed in rather than reached for, and that is the whole point: once a
	 *  chat can run a preset of its own, "the active preset" has two answers, and a store
	 *  picking one of them silently is how a story ends up assembled from one preset's items
	 *  while another's rules rewrite what is sent. Each caller names the preset it means: the
	 *  chat surfaces the chat's, the Prompt Builder the one being edited, the Regex page the
	 *  app's. */
	carriedFrom(preset: PromptPreset | null): RegexRule[] {
		return preset?.regexRules ?? [];
	}

	/** Whether one carried rule runs: the reader's switch where they set one, the author's
	 *  shipped state otherwise. */
	carriedEnabled(rule: RegexRule): boolean {
		return carriedRuleEnabled(rule, this.carriedOverrides);
	}

	setCarriedEnabled(rule: RegexRule, enabled: boolean): void {
		const next = { ...this.carriedOverrides };
		// Landing back on what the author shipped drops the key rather than freezing today's
		// value into this install, so the rule resumes tracking the preset's own updates.
		if (enabled === rule.enabled) delete next[rule.id];
		else next[rule.id] = enabled;
		this.carriedOverrides = next;
		this.persist();
	}

	/**
	 * Every rule that actually runs under one preset: the reader's own, then the ones that
	 * preset carries, then the chat's character card's (`card`), each at its effective switch
	 * position. This is what every consumer reads
	 * (the three `AssembleInput` construction sites and the transcript below), so a preset's
	 * presentation layer can never apply on one surface and not another.
	 */
	effectiveFor(preset: PromptPreset | null, card?: RegexRule[]): RegexRule[] {
		return rulesForChat(rulesInFolders(this.rules, this.folders), this.carriedFrom(preset), card, this.carriedOverrides);
	}

	/** Display-side transform for the chat transcript, under the preset the chat runs. Reads
	 *  $state, so callers inside $derived re-run when the rules change. `depth` is the turn's
	 *  distance from the newest one on screen (0 = newest), which is what a depth-bounded rule
	 *  is measured against. */
	forDisplay(text: string, role: string, depth: number, preset: PromptPreset | null, card?: RegexRule[]): string {
		return applyRegexRules(text, this.effectiveFor(preset, card), role, 'display', depth);
	}

	/** Append a fresh rule and return it (the UI opens its editor). */
	addRule(partial: Partial<RegexRule> = {}): RegexRule {
		const rule = createRegexRule(partial);
		this.rules.push(rule);
		this.persist();
		return rule;
	}

	updateRule(id: string, patch: Partial<Omit<RegexRule, 'id'>>): void {
		const rule = this.rules.find((r) => r.id === id);
		if (!rule) return;
		Object.assign(rule, patch);
		// Editor fields call this per keystroke, so coalesce the writes.
		this.persistSoon();
	}

	removeRule(id: string): void {
		this.rules = this.rules.filter((r) => r.id !== id);
		this.arrange(this.layout());
	}

	/** The copy lands right under its source, in the same folder. */
	duplicateRule(id: string): RegexRule | null {
		const source = this.rules.find((r) => r.id === id);
		if (!source) return null;
		const { id: _sourceId, ...fields } = source;
		const copy = createRegexRule({
			...fields,
			name: `${source.name} (copy)`,
			targets: [...source.targets],
			scopes: [...source.scopes]
		});
		const entries = this.layout();
		for (const [index, entry] of entries.entries()) {
			if (entry.kind === 'rule' && entry.id === id) {
				entries.splice(index + 1, 0, { id: copy.id, kind: 'rule', rule: copy });
				break;
			}
			if (entry.kind === 'folder') {
				const at = entry.rules.findIndex((r) => r.id === id);
				if (at !== -1) {
					entry.rules.splice(at + 1, 0, copy);
					break;
				}
			}
		}
		this.arrange(entries);
		return copy;
	}

	/** The list as shown: loose rules and folders, in running order. A fresh copy each call. */
	layout(): RegexEntry[] {
		return buildRegexLayout({ rules: this.rules, folders: this.folders, order: this.order });
	}

	/** Store a layout. Rules apply in list order, so order is part of the configuration. */
	arrange(entries: RegexEntry[]): void {
		// Rules the caller didn't know about (e.g. a concurrent sync) keep a spot at the end
		// rather than being dropped: arranging must never lose rules.
		const next = flattenRegexLayout(entries);
		const known = new Set(next.rules.map((r) => r.id));
		const live = new Set(this.rules.map((r) => r.id));
		this.rules = [...next.rules.filter((r) => live.has(r.id)), ...this.rules.filter((r) => !known.has(r.id))];
		this.folders = next.folders;
		this.order = next.order;
		this.persist();
	}

	addFolder(): RegexFolder {
		const folder = createRegexFolder();
		this.arrange([...this.layout(), { id: folder.id, kind: 'folder', folder, rules: [] }]);
		return folder;
	}

	updateFolder(id: string, patch: Partial<Pick<RegexFolder, 'name' | 'enabled' | 'collapsed'>>): void {
		const folder = this.folders.find((f) => f.id === id);
		if (!folder) return;
		Object.assign(folder, patch);
		this.persist();
	}

	/** Remove the folder and leave its rules where it stood. */
	removeFolder(id: string): void {
		const entries = this.layout().flatMap((entry): RegexEntry[] =>
			entry.kind === 'folder' && entry.id === id
				? entry.rules.map((rule) => ({ id: rule.id, kind: 'rule', rule }))
				: [entry]
		);
		this.folders = this.folders.filter((f) => f.id !== id);
		this.arrange(entries);
	}

	/** Move one rule to the end of a folder, or out to the end of the list. */
	moveRule(ruleId: string, folderId: string | null): void {
		const rule = this.rules.find((r) => r.id === ruleId);
		if (!rule) return;
		const entries = this.layout().filter((e) => e.id !== ruleId);
		for (const entry of entries) {
			if (entry.kind === 'folder') entry.rules = entry.rules.filter((r) => r.id !== ruleId);
		}
		const target = entries.find((e) => e.kind === 'folder' && e.id === folderId);
		if (target?.kind === 'folder') target.rules.push(rule);
		else entries.push({ id: rule.id, kind: 'rule', rule });
		this.arrange(entries);
	}

	/** Append an import, folders and all (ids already freshened by the parser). */
	importRules(imported: RegexArrangement): void {
		const entries = this.layout();
		this.rules.push(...imported.rules);
		this.arrange([...entries, ...buildRegexLayout(imported)]);
	}

	/** Replace everything with a fresh copy of the shipped starter pack. */
	restoreDefaults(): void {
		this.rules = defaultRegexRules();
		this.folders = [];
		this.order = [];
		this.persist();
	}

	private persistSoon(): void {
		this.writer.schedule();
	}

	/** Write now, dropping a waiting debounced write so it can't fire a second time. */
	private persist(): void {
		this.writer.cancel();
		this.write();
	}

	private write(): Promise<void> {
		return writeSetting(SETTINGS_KEY, {
			rules: this.rules,
			folders: this.folders,
			order: this.order,
			carriedOverrides: this.carriedOverrides
		} satisfies RegexRulesBlob);
	}
}

export const regexRulesStore = new RegexRulesStore();
