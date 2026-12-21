import { db } from '#lib/services/database.ts';
import { imageService } from '#lib/services/imageService.ts';
import type {
	ChatDefaultKey,
	CharacterSprite,
	CharacterVersion,
	LibraryEntry,
	LibraryEntryType,
	LibraryEntryIdentity,
	LibraryEntryData,
	LibrarySeed
} from '#lib/types/library.ts';
import { createEmptyCharacter, createEmptyPersona } from '#lib/types/library.ts';
import type { ImportResult } from '#lib/services/sillyTavernImport.ts';
import type { RegexRule } from '#lib/utils/regex-rules.ts';
import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
import type { BookIndex } from '#lib/lorebook/identity.ts';
import { toastStore } from '#lib/stores/toast.svelte.ts';
import { DebouncedWriter } from '#lib/utils/debounced-write.ts';
import { characterNoteVersionId, normalizeCharacterAuthorsNote, type CharacterAuthorsNote } from '../../../shared/character-authors-note';
import { personaVersionData, readPersonaVersionClaim, type PersonaPortrait } from '#shared/persona-version.ts';
import { captureEditorRows, retainEditorChanges } from '#lib/utils/retain-local-changes.ts';
import {
	clampPortraitFocus,
	isDefaultPortraitFocus,
	type PortraitFocus
} from '#lib/utils/portrait-focus.ts';

/** What a caller may change about an entry's data in one go. Traits are patched field by
 *  field (the editor sends one), everything else is replaced whole. */
type LibraryDataUpdate = Partial<Omit<LibraryEntryData, 'traits'>> & {
	traits?: Partial<LibraryEntryData['traits']>;
};

export interface LibraryEntryUsage {
	chatCount: number;
	castCount: number;
	chatIds: string[];
}

export interface ResolvedLibraryEntity {
	entryId: string;
	type: LibraryEntryType;
	name: string;
	imageUrl?: string;
	tags?: string[];
	traits: LibraryEntryData['traits'];
	traitLabels?: LibraryEntryData['traitLabels'];
	hiddenTraits?: LibraryEntryData['hiddenTraits'];
}

type PrivateNoteRow = { id: string; characterAuthorsNote?: CharacterAuthorsNote };

function snapshotNotes(rows: PrivateNoteRow[]) {
	return new Map(rows.map(row => [row.id, row.characterAuthorsNote]));
}

/** Refresh private notes even when the rest of a row was retained for a local card edit. */
function refreshNotes(rows: PrivateNoteRow[], incoming: PrivateNoteRow[], before: ReturnType<typeof snapshotNotes>) {
	const notes = snapshotNotes(incoming);
	for (const row of rows) {
		if (notes.has(row.id) && row.characterAuthorsNote === before.get(row.id)) {
			row.characterAuthorsNote = notes.get(row.id);
		}
	}
}

class CharacterLibraryStore {
	private static readonly SAVE_DEBOUNCE_MS = 500;

	private _entries = $state<LibraryEntry[]>([]);
	private _versions = $state<CharacterVersion[]>([]);
	private _loading = $state(false);
	private _initialized = $state(false);
	private _selectedEntryId = $state<string | null>(null);
	private writer = new DebouncedWriter(CharacterLibraryStore.SAVE_DEBOUNCE_MS, (id) =>
		this.writeEntry(id)
	);
	// Brand-new entries created via the "New" button that the user hasn't confirmed
	// yet. They live in the DB already (everything is committed) but are treated as
	// throwaway until saved: the editor offers Save/Discard instead of autosave, and
	// leaving the Library while one is open is blocked. Memory-only by design.
	private _unconfirmedNewIds = $state<Set<string>>(new Set());

	get entries() { return this._entries; }
	get loading() { return this._loading; }
	get initialized() { return this._initialized; }
	get selectedEntryId() { return this._selectedEntryId; }

	get selectedEntry() {
		if (!this._selectedEntryId) return null;
		return this._entries.find((entry) => entry.id === this._selectedEntryId) ?? null;
	}

	get characters() {
		return this._entries.filter((entry) => entry.type === 'character');
	}

	get personas() {
		return this._entries.filter((entry) => entry.type === 'persona');
	}

	selectEntry(id: string | null) {
		this._selectedEntryId = id;
	}

	/** True while a freshly created entry hasn't been confirmed (saved/discarded) yet. */
	isUnconfirmedNew(id: string): boolean {
		return this._unconfirmedNewIds.has(id);
	}

	private markUnconfirmedNew(id: string): void {
		const next = new Set(this._unconfirmedNewIds);
		next.add(id);
		this._unconfirmedNewIds = next;
	}

	/** Promote a brand-new entry to a normal one (called on Save). */
	confirmNewEntry(id: string): void {
		if (!this._unconfirmedNewIds.has(id)) return;
		const next = new Set(this._unconfirmedNewIds);
		next.delete(id);
		this._unconfirmedNewIds = next;
	}

	clearSelection() {
		this._selectedEntryId = null;
	}

	/**
	 * Detach a value from reactive state so a caller can hold and mutate it freely.
	 * Everything on the editing path is a state proxy, which is
	 * exactly what `$state.snapshot` is for, and it runs on this path once per
	 * keystroke, so it must not be a JSON round trip.
	 */
	private clone<T>(value: T): T {
		return $state.snapshot(value) as T;
	}

	private getDefaultTraits() {
		return {
			personality: '',
			description: '',
			background: ''
		};
	}

	// ==================== Entry Access ====================

	private getEntryById(id: string): LibraryEntry | null {
		return this._entries.find((entry) => entry.id === id) ?? null;
	}

	/** The rules a character card carries, for the chat that is with it. Reads the live entry,
	 *  so a caller inside `$derived` re-runs when the rules are edited. Empty for no character,
	 *  a persona id, or a card that carries none. */
	regexRulesFor(characterId: string | null | undefined): RegexRule[] | undefined {
		if (!characterId) return undefined;
		const entry = this._entries.find((row) => row.id === characterId && row.type === 'character');
		return entry?.identity.regexRules;
	}

	findByName(type: LibraryEntryType, name: string): LibraryEntry | null {
		const normalized = name.trim().toLowerCase();
		if (!normalized) return null;
		return this._entries.find(
			(entry) => entry.type === type && entry.identity.name.trim().toLowerCase() === normalized
		) ?? null;
	}

	// ==================== Editing & write-through ====================
	//
	// The editor writes onto the entry itself and the shared writer carries it to the
	// server a moment later, the same shape the lorebook and steering stores use, so
	// there is one answer in this app to "where does typed text go". Typing rides
	// `scheduleIdentityEdit`/`scheduleDataEdit`; a discrete action (a tag, a portrait, a
	// version switch) writes at once, because a click must never sit in a timer.

	/** Is an edit to this entry still waiting to reach the server? Reactive: the editor
	 *  header renders its saving state off this. */
	hasPendingWrite(id: string): boolean {
		return this.writer.pending(id);
	}

	/** Commit a waiting write now: one entry, or every pending one. Call before anything
	 *  that reads the server's copy (leaving the editor, forking a version). */
	flushEntry(id?: string): Promise<void> {
		return this.writer.flush(id);
	}

	private async writeEntry(id: string): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) return;
		try {
			await this.persistEntry(entry);
		} catch (error) {
			console.error('Failed to save library entry:', error);
			toastStore.error('Couldn\'t save. Your edits are on screen but not on disk.');
		}
	}

	/** Builds a fresh object from both sides, merging traits one level deep. Runs per
	 *  keystroke, so it copies rather than clones: the result is what gets assigned. */
	private mergeData(base: LibraryEntryData, updates: LibraryDataUpdate): LibraryEntryData {
		return {
			...base,
			...updates,
			traits: {
				...base.traits,
				...(updates.traits ?? {})
			}
		};
	}

	/** Debounced identity edit: the editor's name field. */
	scheduleIdentityEdit(id: string, updates: Partial<LibraryEntryIdentity>): void {
		const entry = this.getEntryById(id);
		if (!entry) return;
		entry.identity = { ...entry.identity, ...updates };
		entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
		this.writer.schedule(id);
	}

	/** Debounced data edit: the editor's trait fields. */
	scheduleDataEdit(id: string, updates: LibraryDataUpdate): void {
		const entry = this.getEntryById(id);
		if (!entry) return;
		entry.data = this.mergeData(entry.data, updates);
		entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
		this.writer.schedule(id);
	}

	getResolvedEntity(entryId: string): ResolvedLibraryEntity | null {
		const entry = this.getEntryById(entryId);
		if (!entry) return null;

		return {
			entryId: entry.id,
			type: entry.type,
			name: entry.identity.name,
			imageUrl: entry.identity.imageUrl,
			tags: entry.identity.tags,
			traits: entry.data.traits,
			traitLabels: entry.data.traitLabels,
			hiddenTraits: entry.data.hiddenTraits
		};
	}

	// ==================== Load ====================

	// Versions land BEFORE entries in both loaders, and that order is load-bearing: an
	// entry becoming findable is what makes readers resolve its pinned version row
	// (dataForVersion, which throws on a missing row). Assigning entries first opens a
	// window (one await wide, but enough for effects to flush) where a versioned
	// character is visible against a stale/empty version list.
	async load(): Promise<void> {
		if (this._initialized) return;
		this._loading = true;
		try {
			this._versions = await db.getAllCharacterVersions();
			this._entries = await db.getAllLibraryEntries();
			this._initialized = true;
		} finally {
			this._loading = false;
		}
	}

	async refresh(): Promise<void> {
		const ticket = ++this.refreshTicket;
		const beforeEntries = captureEditorRows(this._entries), beforeVersions = captureEditorRows(this._versions);
		const beforeNotes = snapshotNotes(this._entries), beforeVersionNotes = snapshotNotes(this._versions);
		this._loading = true;
		try {
			// Commit what this device has typed but not yet sent, so the refetch can't hand
			// back a row that is older than what is on screen.
			await this.writer.flush();
			const versions = await db.getAllCharacterVersions();
			const rows = await db.getAllLibraryEntries();
			if (ticket !== this.refreshTicket) return;
			this._versions = retainEditorChanges(versions, beforeVersions, this._versions);
			refreshNotes(this._versions, versions, beforeVersionNotes);
			// Typing carries on through those awaits, and an entry with a write still pending
			// is one that was touched since the flush, so the copy on screen is the newer one.
			// Keep it; its own pending write carries it to the server a moment later.
			this._entries = retainEditorChanges(rows, beforeEntries, this._entries);
			// A card's pending trait edits must not hide another chat's private-note update.
			// Keep a note edited DURING this read, but refresh untouched note fields even
			// when the rest of the entry was retained to protect local card typing.
			refreshNotes(this._entries, rows, beforeNotes);
		} finally {
			if (ticket === this.refreshTicket) this._loading = false;
		}
	}
	private refreshTicket = 0;

	// ==================== Create / Import ====================

	private buildEntryFromEntityData(
		type: LibraryEntryType,
		entity: LibrarySeed,
		createdAt = Date.now(),
		updatedAt = Date.now()
	): LibraryEntry {
		const plain = this.clone(entity);
		const identity: LibraryEntryIdentity = {
			name: plain.name ?? '',
			...(plain.alias ? { alias: plain.alias } : {}),
			imageUrl: plain.imageUrl,
			tags: plain.tags ? [...plain.tags] : [],
			...(type === 'character' && plain.regexRules?.length ? { regexRules: plain.regexRules } : {})
		};
		const data: LibraryEntryData = {
			traits: plain.traits ?? this.getDefaultTraits(),
			...(plain.cardMetadata ? { cardMetadata: plain.cardMetadata } : {}),
			traitLabels: plain.traitLabels,
			hiddenTraits: plain.hiddenTraits,
			alternateGreetings: plain.alternateGreetings
		};

		return {
			id: crypto.randomUUID(),
			type,
			identity,
			data,
			isFavorite: false,
			createdAt,
			updatedAt
		};
	}

	private async createEntryFromEntityData(
		type: LibraryEntryType,
		entity: LibrarySeed,
		options?: { cloneImage?: boolean }
	): Promise<LibraryEntry> {
		const entry = this.buildEntryFromEntityData(type, this.clone(entity));

		if (options?.cloneImage && entry.identity.imageUrl) {
			const clonedPath = await imageService.copyImage(entry.identity.imageUrl);
			if (clonedPath) {
				entry.identity.imageUrl = clonedPath;
			}
		}

		await db.insertLibraryEntry(entry);
		this._entries = [entry, ...this._entries];
		return entry;
	}

	async saveCharacter(
		character: LibrarySeed,
		options?: { cloneImage?: boolean }
	): Promise<LibraryEntry> {
		return this.createEntryFromEntityData('character', character, options);
	}

	async savePersona(
		persona: LibrarySeed,
		options?: { cloneImage?: boolean }
	): Promise<LibraryEntry> {
		return this.createEntryFromEntityData('persona', persona, options);
	}

	async createCharacter(): Promise<LibraryEntry> {
		const character = createEmptyCharacter();
		character.tags = [];
		const entry = await this.createEntryFromEntityData('character', character);
		this.markUnconfirmedNew(entry.id);
		return entry;
	}

	async createPersona(): Promise<LibraryEntry> {
		const persona = createEmptyPersona();
		const entry = await this.createEntryFromEntityData('persona', persona);
		this.markUnconfirmedNew(entry.id);
		return entry;
	}

	/**
	 * Land one parsed SillyTavern card, and answer with the book it ended up on so the caller
	 * can say whether that book arrived or was already here.
	 *
	 * **A card's lorebook is a link, not a copy, wherever one can be resolved.** One book shared
	 * by twenty cards is one book on the shelf and twenty links to it; without that, importing a
	 * profile shelves it twenty times (architecture/sillytavern-interchange.md).
	 */
	async importFromSillyTavern(
		importResult: ImportResult,
		options: {
			importLorebook?: boolean;
			/** Where "have we got this book already" is answered, over the shelf as it stood when
			 *  the run started plus everything the run has landed since. Without one, every card
			 *  in a batch shelves its own copy of the book they share. */
			bookIndex?: BookIndex;
		} = {}
	): Promise<{ entry: LibraryEntry; book: { id: string; created: boolean } | null }> {
		const character = { ...importResult.character };
		const isPersona = importResult.entryType === 'persona';
		if (!isPersona && importResult.versions?.length && importResult.versions.filter((v) => v.active).length !== 1) {
			throw new Error('Import file must mark exactly one active character version.');
		}

		if (importResult.imageFile) {
			const imageUrl = await imageService.saveImage(
				importResult.imageFile,
				isPersona ? 'personas' : 'characters'
			);
			character.imageUrl = imageUrl;
		}
		if (!character.tags) {
			character.tags = [];
		}

		const created = isPersona ? await this.savePersona(character) : await this.saveCharacter(character);
		const entry = this.getEntryById(created.id)!;

		// A ChungusHub v2 export travels with every variant of a versioned character;
		// rebuild the rows with fresh ids and land the entry on the variant it was on.
		if (!isPersona && importResult.versions?.length) {
			const now = Date.now();
			let activeId: string | null = null;
			for (const [i, v] of importResult.versions.entries()) {
				const version: CharacterVersion = {
					id: crypto.randomUUID(),
					entryId: entry.id,
					name: v.name,
					data: this.clone(v.data),
					createdAt: now + i,
					updatedAt: now + i
				};
				await db.insertCharacterVersion(version);
				this._versions = [...this._versions, version];
				if (v.active) activeId = version.id;
			}
			// An export without an active mark is malformed, so surface it instead of
			// guessing which variant the character should be on.
			if (!activeId) throw new Error('Import file marks no active character version.');
			entry.activeVersionId = activeId;
			entry.data = this.clone(this.getVersion(activeId)!.data);
			await this.persistEntry(entry);
		}

		if (entry.data.cardMetadata && entry.identity.imageUrl) entry.data.cardMetadata.portraitPath = entry.identity.imageUrl;
		for (const { asset, file } of importResult.assetImages ?? []) {
			try {
				if (asset.type === 'background') {
					const path = await imageService.saveImage(file, 'backgrounds');
					const metadata = entry.data.cardMetadata!;
					const index = metadata.assets?.findIndex((candidate) => candidate.type === asset.type && candidate.name === asset.name && candidate.uri === asset.uri) ?? -1;
					metadata.assetPaths = { ...metadata.assetPaths, [index]: path };
					if (!metadata.backgroundPath || asset.name === 'main') metadata.backgroundPath = path;
					await this.persistEntry(entry);
				}
			} catch {
				toastStore.error(`Asset "${asset.name}" was preserved in the card but could not be added to its image controls.`);
			}
		}
		if (entry.data.cardMetadata) await this.persistEntry(entry);

		// The card's lorebook, but only when the caller opted in (import is user-confirmed).
		// A book already on the shelf is linked; only one nothing here matches is shelved.
		let book: { id: string; created: boolean } | null = null;
		if (options.importLorebook) {
			const embedded = importResult.lorebook;
			const shelved = embedded && embedded.entries.length > 0 ? embedded : null;
			const existing = (shelved ? options.bookIndex?.same(shelved) : null) ?? null;
			if (existing) {
				book = { id: existing, created: false };
			} else if (shelved) {
				await lorebookStore.addBook(shelved);
				options.bookIndex?.add(shelved);
				book = { id: shelved.id, created: true };
			}
			if (book) {
				entry.data.lorebookIds = [...(entry.data.lorebookIds ?? []), book.id];
				await this.persistEntry(entry);
			}
		}

		return { entry, book };
	}

	// ==================== Update ====================

	private async persistEntry(entry: LibraryEntry): Promise<void> {
		// This sends the whole entry, so a debounced write still waiting for it would only
		// repeat the same row, and broadcast it to every other device a second time.
		this.writer.cancel(entry.id);
		entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
		await db.updateLibraryEntry(entry);
		this._entries = [...this._entries];
		// The server mirrors every save into the active variant's row (server/db.ts
		// updateLibraryEntry), so mirror it into our cached rows too. Readers resolve a
		// pin THROUGH the row now (dataForVersion), and the `library` sync broadcast
		// skips the device that wrote, so nothing else would ever refresh this copy.
		if (entry.activeVersionId) {
			const activeId = entry.activeVersionId;
			this._versions = this._versions.map((v) =>
				v.id === activeId ? { ...v, data: entry.type === 'persona' ? personaVersionData(entry.data, v.data.personaPortrait) : this.clone(entry.data), updatedAt: entry.updatedAt } : v
			);
		}
	}

	async updateIdentity(id: string, updates: Partial<LibraryEntryIdentity>): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) return;

		entry.identity = {
			...this.clone(entry.identity),
			...this.clone(updates)
		};
		await this.persistEntry(entry);
	}

	/** Merge changes into the entry's live data (= the active version's content; the
	 *  server mirrors the save into the active row) and write at once. */
	async updateData(id: string, updates: LibraryDataUpdate): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) throw new Error('That entry no longer exists.');
		entry.data = this.mergeData(entry.data, updates);
		await this.persistEntry(entry);
	}

	/** Set (or clear, with null) one of what a new chat with this character starts on. Each
	 *  key is a sibling of `data`, so none of them mirrors into a version row: who plays a
	 *  story and where it is sent are not properties of one variant of the character. */
	async setChatDefault<K extends ChatDefaultKey>(id: string, key: K, value: LibraryEntry[K] | null): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) throw new Error('That entry no longer exists.');
		if (value) entry[key] = value;
		else delete entry[key];
		await this.persistEntry(entry);
	}

	/** Independent patch: a private note must not flush/overwrite a card being edited. */
	async updateCharacterAuthorsNote(id: string, note: CharacterAuthorsNote, versionId: string | null = null): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry || entry.type !== 'character') throw new Error('That character no longer exists.');
		const saved = await db.updateCharacterAuthorsNote(id, normalizeCharacterAuthorsNote(note), versionId);
		if (versionId) {
			this._versions = this._versions.map(version => version.id === versionId && version.entryId === id
				? { ...version, characterAuthorsNote: saved, updatedAt: Math.max(Date.now(), version.updatedAt + 1) }
				: version);
			return;
		}
		const current = this.getEntryById(id);
		if (!current) return;
		current.characterAuthorsNote = saved;
		current.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
		this._entries = [...this._entries];
	}

	/** Trait-only `updateData`. The proposal apply path writes through here right after
	 *  forking a version. */
	updateTraits(id: string, changes: Partial<LibraryEntryData['traits']>): Promise<void> {
		return this.updateData(id, { traits: changes });
	}

	/** A framing belongs to the picture it was aimed at, so a new portrait arrives unframed
	 *  rather than inheriting coordinates chosen for a picture that is no longer there. */
	async updateEntryImage(id: string, file: File | null): Promise<string | null> {
		const entry = this.getEntryById(id);
		if (!entry) return null;
		const currentImage = entry.identity.imageUrl;

		if (!file) {
			entry.identity = {
				...this.clone(entry.identity),
				imageUrl: undefined,
				portraitFocus: undefined
			};
			await this.persistEntry(entry);
			if (currentImage) await imageService.deleteImage(currentImage);
			return null;
		}

		const imagePath = await imageService.saveImage(file, entry.type === 'persona' ? 'personas' : 'characters');
		entry.identity = {
			...this.clone(entry.identity),
			imageUrl: imagePath,
			portraitFocus: undefined
		};
		await this.persistEntry(entry);
		if (currentImage && currentImage !== imagePath) await imageService.deleteImage(currentImage);
		return imagePath;
	}

	/** Aim the portrait (architecture/library.md). A discrete act, so it writes at once;
	 *  the centred default is stored as nothing, so an untouched entry keeps a bare row. */
	async setPortraitFocus(id: string, focus: PortraitFocus | null): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) throw new Error('That entry no longer exists.');
		const next = focus ? clampPortraitFocus(focus) : null;
		entry.identity = {
			...this.clone(entry.identity),
			portraitFocus: next && !isDefaultPortraitFocus(next) ? next : undefined
		};
		await this.persistEntry(entry);
	}

	private async savePersonaVersionPortrait(entryId: string, versionId: string, portrait: PersonaPortrait | null, expectedImageUrl?: string | null): Promise<void> {
		const version = await db.setPersonaVersionPortrait(entryId, versionId, portrait, expectedImageUrl);
		this._versions = this._versions.map(current => current.id === versionId ? {
			...current,
			data: personaVersionData(current.data, version.data.personaPortrait),
			updatedAt: Math.max(current.updatedAt, version.updatedAt)
		} : current);
	}

	async updatePersonaVersionImage(entryId: string, versionId: string, file: File | null, expectedImageUrl?: string | null): Promise<void> {
		const imageUrl = file ? await imageService.saveImage(file, 'personas') : null;
		try {
			await this.savePersonaVersionPortrait(entryId, versionId, imageUrl ? { imageUrl } : null, expectedImageUrl);
		} catch (error) {
			if (imageUrl) await imageService.deleteImage(imageUrl).catch(() => {});
			throw error;
		}
	}

	async setPersonaVersionPortraitFocus(entryId: string, versionId: string, imageUrl: string, focus: PortraitFocus | null): Promise<void> {
		const next = focus ? clampPortraitFocus(focus) : null;
		await this.savePersonaVersionPortrait(entryId, versionId, {
			imageUrl, portraitFocus: next && !isDefaultPortraitFocus(next) ? next : undefined
		}, imageUrl);
	}

	private editedPortrait(entry: LibraryEntry) {
		const version = entry.type === 'persona' && entry.activeVersionId ? this.getVersion(entry.activeVersionId) : null;
		return version?.data.personaPortrait ?? entry.identity;
	}

	async duplicateEntry(id: string): Promise<LibraryEntry | null> {
		const original = this.getEntryById(id);
		if (!original) return null;

		const portrait = this.editedPortrait(original);
		const copiedImageUrl = portrait.imageUrl ? (await imageService.copyImage(portrait.imageUrl)) ?? undefined : undefined;

		// Legacy image references are retained for existing backups; copies own their files.
		let copiedGallery: string[] | undefined;
		if (original.identity.gallery?.length) {
			copiedGallery = [];
			for (const path of original.identity.gallery) {
				const copiedPath = await imageService.copyImage(path);
				if (copiedPath) copiedGallery.push(copiedPath);
			}
		}
		// Keep legacy file ownership independent when duplicating existing data.
		const copiedSprites: CharacterSprite[] = [];
		const copiedSpritePathByOriginal = new Map<string, string>();
		for (const sprite of original.identity.sprites ?? []) {
			const copiedPath = await imageService.copyImage(sprite.path);
			if (copiedPath) {
				copiedSprites.push({ path: copiedPath, label: sprite.label });
				copiedSpritePathByOriginal.set(sprite.path, copiedPath);
			}
		}

		const duplicatedEntry: LibraryEntry = {
			id: crypto.randomUUID(),
			type: original.type,
			identity: {
				...this.clone(original.identity),
				name: `${original.identity.name || 'Unnamed'} (Copy)`,
				imageUrl: copiedImageUrl,
				portraitFocus: copiedImageUrl ? this.clone(portrait.portraitFocus) : undefined,
				gallery: copiedGallery,
				sprites: copiedSprites.length ? copiedSprites : undefined,
				defaultSprite: original.identity.defaultSprite
					? copiedSpritePathByOriginal.get(original.identity.defaultSprite)
					: undefined
			},
			data: this.clone(original.data),
			isFavorite: false,
			createdAt: Date.now(),
			updatedAt: Date.now()
		};

		await db.insertLibraryEntry(duplicatedEntry);
		this._entries = [duplicatedEntry, ...this._entries];
		return duplicatedEntry;
	}

	/**
	 * Create the other kind of entry from this one: a persona from a character, a character
	 * from a persona. It is a **copy, never a flip of `type`**: chats name their character by
	 * id, version rows hang off it, and every user message carries the id of the persona it
	 * was sent with, so a row that changed kind under them would leave all three pointing at
	 * something that no longer answers. The source is left untouched.
	 *
	 * `description` is the text the conversion dialog settled on (a character folds through
	 * `personaDescriptionFromCharacter`, a persona travels verbatim). The portrait and its
	 * framing come along, copied into the new kind's own folder, and so do the linked
	 * lorebooks, since both kinds link books. Nothing shaped like a character does: versions,
	 * greetings, sprites, gallery, tags and the card metadata stay where they were authored.
	 */
	async convertEntry(id: string, description: string): Promise<LibraryEntry> {
		const source = this.getEntryById(id);
		if (!source) throw new Error('That entry no longer exists.');
		const type: LibraryEntryType = source.type === 'character' ? 'persona' : 'character';
		const portrait = this.editedPortrait(source);

		// The new entry owns its art outright, like every other entry: a shared path would
		// die with whichever of the two is deleted first.
		const imageUrl = portrait.imageUrl
			? ((await imageService.copyImage(
					portrait.imageUrl,
					type === 'persona' ? 'personas' : 'characters'
				)) ?? undefined)
			: undefined;

		const entry: LibraryEntry = {
			id: crypto.randomUUID(),
			type,
			identity: {
				name: source.identity.name,
				alias: source.identity.alias,
				imageUrl,
				tags: [],
				// The framing belongs to the picture, and this is the same picture.
				portraitFocus: imageUrl ? this.clone(portrait.portraitFocus) : undefined
			},
			data: {
				traits: { ...this.getDefaultTraits(), description },
				lorebookIds: source.data.lorebookIds ? [...source.data.lorebookIds] : undefined
			},
			isFavorite: false,
			createdAt: Date.now(),
			updatedAt: Date.now()
		};

		await db.insertLibraryEntry(entry);
		this._entries = [entry, ...this._entries];
		return entry;
	}

	async toggleFavorite(id: string): Promise<void> {
		const entry = this.getEntryById(id);
		if (!entry) return;

		const isFavorite = !entry.isFavorite;
		this._entries = this._entries.map(row => row.id === id ? { ...row, isFavorite } : row);
		await db.updateLibraryEntryFavorite(id, isFavorite);
	}

	async updateTags(id: string, tags: string[]): Promise<void> {
		await this.updateIdentity(id, { tags: [...tags] });
	}

	// ==================== Character Versions ====================
	//
	// Versions are named variants, not a linear history: the user forks BEFORE changing
	// (like copying the character and working on the copy), switches freely, and chats
	// pin the exact variant they were played with. The entry's `data` is always the active
	// variant's content, so the editor, autosave and every existing reader stay untouched;
	// the server mirrors each save into the active row so parked rows are the only frozen
	// ones. A character with no version rows is simply unversioned (pre-feature behavior).

	/** All versions of an entry, in creation order. Empty = unversioned. */
	versionsFor(entryId: string): CharacterVersion[] {
		return this._versions.filter((v) => v.entryId === entryId);
	}

	getVersion(versionId: string): CharacterVersion | null {
		return this._versions.find((v) => v.id === versionId) ?? null;
	}

	authorsNoteForVersion(entry: LibraryEntry | null | undefined, pinnedVersionId?: string | null): CharacterAuthorsNote | undefined {
		if (entry?.type !== 'character') return;
		const id = characterNoteVersionId(entry, pinnedVersionId);
		if (!id) return entry.characterAuthorsNote;
		const version = this.getVersion(id);
		return version?.entryId === entry.id ? version.characterAuthorsNote : undefined;
	}

	/** The data a chat pinned to `versionId` plays against: that row's content, full
	 *  stop. Being the active variant earns it no shortcut, so which variant a chat
	 *  uses never depends on where the library's active pointer happens to sit. Null
	 *  (unversioned characters, legacy chats) reads the entry's live data.
	 *
	 *  A pin with no row is a dangling pin and throws, exactly like the generation path
	 *  (prompt-builder): falling back to `entry.data` would quietly serve a DIFFERENT
	 *  variant of the character. (Reactive meter path; the generation path resolves the
	 *  same rule from the db.) */
	dataForVersion(entry: LibraryEntry, versionId: string | null): LibraryEntryData {
		if (!versionId) return entry.data;
		const version = this.getVersion(versionId);
		if (!version || version.entryId !== entry.id) {
			throw new Error(
				'This chat is pinned to a character version that no longer exists. Repin it from the version menu.'
			);
		}
		return version.data;
	}

	/** chatId-count per version of an entry. Drives delete guards and menu labels. */
	async versionUsage(entryId: string): Promise<Record<string, number>> {
		const chats = await db.getAllChats();
		const out: Record<string, number> = {};
		const persona = this.getEntryById(entryId)?.type === 'persona';
		const original = persona ? this.versionsFor(entryId)[0]?.id : undefined;
		for (const chat of chats) {
			if (persona) {
				const claim = readPersonaVersionClaim(chat.featureState);
				const version = claim?.persona === entryId ? claim.version ?? original : null;
				if (version) out[version] = (out[version] ?? 0) + 1;
				continue;
			}
			if (chat.characterId !== entryId || !chat.characterVersionId) continue;
			out[chat.characterVersionId] = (out[chat.characterVersionId] ?? 0) + 1;
		}
		return out;
	}

	/**
	 * Fork the current state as a new named version and make it active. The user edits
	 * the fork; the state they forked FROM stays parked and untouched.
	 *
	 * First fork of an unversioned character also materializes the current state as a
	 * baseline row and anchors every existing chat of the character to it, so they keep
	 * exactly what they were played against. This runs once, at the moment the user opts
	 * into versioning, never on load.
	 */
	async createVersion(entryId: string, name: string): Promise<CharacterVersion | null> {
		const entry = this.getEntryById(entryId);
		if (!entry) return null;
		// Send any pending editor keystrokes first, so the fork captures what the user sees.
		await this.flushEntry(entryId);
		const expectedActive = entry.activeVersionId ?? null;
		const added = entry.type === 'persona'
			? await db.forkPersonaVersion(entryId, name, expectedActive)
			: await db.forkCharacterVersion(entryId, name, expectedActive);
		const fork = added.at(-1)!;
		const addedIds = new Set(added.map(version => version.id));
		this._versions = [...this._versions.filter(version => !addedIds.has(version.id)), ...added];
		entry.activeVersionId = fork.id;
		entry.data = entry.type === 'persona'
			? { ...entry.data, traits: { ...entry.data.traits, description: fork.data.traits.description } }
			: this.clone(fork.data);
		entry.updatedAt = fork.updatedAt;
		this._entries = [...this._entries];
		return fork;
	}

	/** Switch which variant the entry's live data is. Pending edits are parked into the
	 *  outgoing variant's row first (the flush commits while it is still active), so
	 *  nothing is lost and nothing bleeds across variants. */
	async switchActiveVersion(entryId: string, versionId: string): Promise<void> {
		const entry = this.getEntryById(entryId);
		if (!entry || entry.activeVersionId === versionId) return;
		const version = this._versions.find((v) => v.id === versionId && v.entryId === entryId);
		if (!version) throw new Error('That version does not belong to this entry.');
		await this.flushEntry(entryId);
		const previous = { data: entry.data, activeVersionId: entry.activeVersionId, updatedAt: entry.updatedAt };
		const next = entry.type === 'persona'
			? { ...entry.data, traits: { ...entry.data.traits, description: version.data.traits.description } }
			: this.clone(version.data);
		entry.data = next;
		entry.activeVersionId = versionId;
		try {
			await this.persistEntry(entry);
		} catch (error) {
			// A rejected switch must not leave the editor pointing to an unsaved draft.
			if (entry.activeVersionId === versionId && !this.writer.pending(entryId)) Object.assign(entry, previous);
			throw error;
		}
	}

	async renameVersion(versionId: string, name: string): Promise<void> {
		await db.renameCharacterVersion(versionId, name);
		this._versions = this._versions.map((v) =>
			v.id === versionId ? { ...v, name, updatedAt: Date.now() } : v
		);
	}

	/** Delete a version. Chats pinned to it are refused loudly, since deleting their
	 *  variant would silently corrupt pinned state. Deleting the active version first
	 *  switches the entry to another variant; the last remaining one is refused (the
	 *  menu hides its delete button, this guard keeps it honest). */
	async deleteVersion(versionId: string): Promise<void> {
		const version = this.getVersion(versionId);
		if (!version) return;
		const usage = await this.versionUsage(version.entryId);
		const pinned = usage[versionId] ?? 0;
		if (pinned > 0) {
			throw new Error(
				`${pinned} chat${pinned === 1 ? ' is' : 's are'} pinned to "${version.name}". Repin ${pinned === 1 ? 'it' : 'them'} first.`
			);
		}
		const entry = this.getEntryById(version.entryId);
		if (entry?.activeVersionId === versionId) {
			const fallback = this._versions.find(
				(v) => v.entryId === version.entryId && v.id !== versionId
			);
			if (!fallback) {
				throw new Error('This is the only version: there is nothing to switch back to.');
			}
			await this.switchActiveVersion(version.entryId, fallback.id);
		}
		await db.deleteCharacterVersion(versionId);
		this._versions = this._versions.filter((v) => v.id !== versionId);
	}

	// ==================== Usage / Lorebook ====================

	/** How many chats are bound to this entry as their character. */
	async getEntryUsage(id: string): Promise<LibraryEntryUsage> {
		const chats = await db.getAllChats();
		const chatIds = chats.filter((chat) => chat.characterId === id).map((chat) => chat.id);
		return {
			chatCount: chatIds.length,
			castCount: chatIds.length,
			chatIds
		};
	}

	async deleteEntry(id: string): Promise<LibraryEntryUsage> {
		const entry = this.getEntryById(id);
		const usage = await this.getEntryUsage(id);
		// Nothing left to send for a row that is about to be gone.
		this.writer.cancel(id);

		// The row goes FIRST, because it is the only step that can refuse: the last persona is
		// undeletable and the server is where that floor lives (architecture/library.md). A
		// sweep that ran ahead of it would have unbound chats and taken the portrait off an
		// entry that is still in the library.
		await db.deleteLibraryEntry(id);

		// Unbind any chats that pointed at this character so they don't dangle. The
		// version pin goes with it: it referenced a row that cascaded away above.
		for (const chatId of usage.chatIds) {
			await db.updateChat({ id: chatId, characterId: null, characterVersionId: null });
		}

		if (entry?.identity.imageUrl) {
			await imageService.deleteImage(entry.identity.imageUrl);
		}
		for (const path of new Set(entry?.identity.gallery ?? [])) {
			await imageService.deleteImage(path);
		}
		// Sprites are their own set, so their files are swept on their own too. What the row
		// names is still the whole of it.
		for (const sprite of entry?.identity.sprites ?? []) {
			await imageService.deleteImage(sprite.path);
		}

		this.confirmNewEntry(id);
		this._entries = this._entries.filter((libraryEntry) => libraryEntry.id !== id);
		// Version rows cascade with the entry in the DB; mirror that here.
		this._versions = this._versions.filter((v) => v.entryId !== id);
		return usage;
	}

	// ==================== Bulk operations ====================
	//
	// Chat lookups are fetched once. Deletions publish each confirmed success so a
	// later refusal cannot leave already-deleted entries visible in a partial batch.

	/** Aggregate chat binding across a selection, for the bulk-delete warning. */
	async getEntriesUsage(ids: string[]): Promise<{ boundCount: number; chatCount: number }> {
		const idSet = new Set(ids);
		const chats = await db.getAllChats();
		const bound = new Set<string>();
		let chatCount = 0;
		for (const chat of chats) {
			if (chat.characterId && idSet.has(chat.characterId)) {
				bound.add(chat.characterId);
				chatCount++;
			}
		}
		return { boundCount: bound.size, chatCount };
	}

	/** Returns the ids of chats that were unbound, so the caller can mirror it in memory. */
	async deleteEntries(ids: string[]): Promise<string[]> {
		if (ids.length === 0) return [];
		const idSet = new Set(ids);

		// Keep one chat lookup, but let the server accept each deletion before touching
		// that entry's files or bindings (the last-persona guard can refuse a deletion).
		const chats = await db.getAllChats();
		const unboundChatIds: string[] = [];

		for (const id of ids) {
			const entry = this.getEntryById(id);
			this.writer.cancel(id);
			await db.deleteLibraryEntry(id);
			this._entries = this._entries.filter(row => row.id !== id);
			this._versions = this._versions.filter(row => row.entryId !== id);
			for (const chat of chats.filter(chat => chat.characterId === id)) {
				await db.updateChat({ id: chat.id, characterId: null, characterVersionId: null });
				unboundChatIds.push(chat.id);
			}
			if (entry?.identity.imageUrl) await imageService.deleteImage(entry.identity.imageUrl);
			for (const path of new Set(entry?.identity.gallery ?? [])) {
				await imageService.deleteImage(path);
			}
			for (const sprite of entry?.identity.sprites ?? []) {
				await imageService.deleteImage(sprite.path);
			}
			this.confirmNewEntry(id);
		}

		this._entries = this._entries.filter((entry) => !idSet.has(entry.id));
		this._versions = this._versions.filter((v) => !idSet.has(v.entryId));
		return unboundChatIds;
	}

	async setFavoriteMany(ids: string[], isFavorite: boolean): Promise<void> {
		let changed = false;
		for (const id of ids) {
			const entry = this.getEntryById(id);
			if (!entry || entry.isFavorite === isFavorite) continue;
			this._entries = this._entries.map(row => row.id === id ? { ...row, isFavorite } : row);
			await db.updateLibraryEntryFavorite(id, isFavorite);
			changed = true;
		}
		if (changed) this._entries = [...this._entries];
	}

	/** Add the given tags to every entry that's missing them. Returns how many changed. */
	async addTagsMany(ids: string[], tags: string[]): Promise<number> {
		const clean = Array.from(new Set(tags.map((t) => t.trim()).filter(Boolean)));
		if (clean.length === 0 || ids.length === 0) return 0;
		let changed = 0;
		for (const id of ids) {
			const entry = this.getEntryById(id);
			if (!entry) continue;
			const existing = entry.identity.tags ?? [];
			const merged = [...existing];
			for (const tag of clean) if (!merged.includes(tag)) merged.push(tag);
			if (merged.length === existing.length) continue;
			entry.identity = { ...this.clone(entry.identity), tags: merged };
			entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
			await db.updateLibraryEntry(entry);
			changed++;
		}
		if (changed) this._entries = [...this._entries];
		return changed;
	}

	/** Strip the given tags from every selected entry. Returns how many changed. */
	async removeTagsMany(ids: string[], tags: string[]): Promise<number> {
		const toRemove = new Set(tags.map((t) => t.trim()).filter(Boolean));
		if (toRemove.size === 0 || ids.length === 0) return 0;
		let changed = 0;
		for (const id of ids) {
			const entry = this.getEntryById(id);
			if (!entry) continue;
			const existing = entry.identity.tags ?? [];
			const filtered = existing.filter((tag) => !toRemove.has(tag));
			if (filtered.length === existing.length) continue;
			entry.identity = { ...this.clone(entry.identity), tags: filtered };
			entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
			await db.updateLibraryEntry(entry);
			changed++;
		}
		if (changed) this._entries = [...this._entries];
		return changed;
	}

	/** Get all unique tags across all entries */
	get allTags(): string[] {
		const tagSet = new Set<string>();
		for (const entry of this._entries) {
			if (entry.identity.tags) {
				for (const tag of entry.identity.tags) {
					tagSet.add(tag);
				}
			}
		}
		return Array.from(tagSet).sort();
	}
}

export const characterLibraryStore = new CharacterLibraryStore();
