<script lang="ts">
	/**
	 * What this story is running on, and the one place to change it.
	 *
	 * A chat can claim its own persona, its own preset, its own connection and its own
	 * character version, and it can attach lorebooks of its own on top of the ones its cards
	 * already bring, or leave out one the wider setup brings it.
	 * Claiming happens here, in the chat, because a chat can only claim things it can name;
	 * the Connections page and the Library keep speaking for the app.
	 *
	 * The panel is **two levels in one place**, and that is what makes it survive a library
	 * of forty personas and a fifth claimable thing landing next year. Level 1 groups the
	 * summary rows by character, persona and connection. Level 2 replaces the same panel's
	 * contents with one category's list, drilled in place rather than raised as a second
	 * floating layer, since a popover growing another popover has nowhere to go inside a
	 * composer. `categories` defines the rows and their pickers, and the sections set their order.
	 *
	 * The chip stands whenever a chat is open rather than appearing on divergence: it is a
	 * readout of the story's setup first and a control second, and a control that shows up
	 * only once something is odd is a control nobody knows exists.
	 */
	import { tick, type Snippet } from 'svelte';
	import Dialog from '#lib/components/ui/Dialog.svelte';
	import { reducedMotion, SCREEN_EASING } from '#lib/components/ui/surface-motion.ts';
	import Icon, { type IconName } from '#lib/components/ui/Icon.svelte';
	import InfoTip from '#lib/components/ui/InfoTip.svelte';
	import OverrideMark from '#lib/components/ui/OverrideMark.svelte';
	import { chatStore } from '#lib/stores/chat.svelte.ts';
	import { characterLibraryStore } from '#lib/stores/characterLibrary.svelte.ts';
	import { connectionStore } from '#lib/stores/connections.svelte.ts';
	import { toastStore } from '#lib/stores/toast.svelte.ts';
	import { imageService } from '#lib/services/imageService.ts';
	import { presetService } from '#lib/services/presets.svelte.ts';
	import { portraitFocusStyle } from '#lib/utils/portrait-focus.ts';
	import { foldForSearch } from '#lib/components/library/browse.ts';
	import { lorebookStore } from '#lib/lorebook/store.svelte.ts';
	import { sortLorebooks } from '#lib/lorebook/types.ts';
	import { storyRoleName } from '#lib/types/library.ts';
	import { lorebookViewPrefs } from '#lib/stores/lorebookViewPrefs.svelte.ts';
	import {
		chatConnectionClaim,
		chatConnectionId,
		chatLorebookClaim,
		chatMutedLorebookClaim,
		chatPersonaClaim,
		chatPersonaVersionClaim,
		chatPersonaEntry,
		chatPreset,
		chatPresetClaim,
		chatPresetId
	} from '#lib/utils/chat-setup.ts';

	/** Past this a portrait+name list is mostly scrolling, so the persona list flips to a
	 *  three-across face grid: same rows of pixels, roughly twice the personas in them.
	 *  Personas are faces, and a name-only list throws away the one cue that makes a large
	 *  library scannable. */
	const PERSONA_GRID_THRESHOLD = 12;

	/** Below this a list is short enough to read whole, and a search field is a control that
	 *  costs more attention than the scrolling it saves. Same number and same reasoning as
	 *  the import plan's group filter. */
	const SEARCH_FROM = 8;

	type CategoryId = 'persona' | 'persona-version' | 'preset' | 'connection' | 'version' | 'lorebook';
	const SETUP_SECTIONS: { label: string; icon: IconName; ids: CategoryId[] }[] = [
		{ label: 'Character', icon: 'users', ids: ['version', 'lorebook'] },
		{ label: 'Persona', icon: 'user', ids: ['persona', 'persona-version'] },
		{ label: 'Connection', icon: 'globe', ids: ['connection', 'preset'] }
	];

	interface SetupOption {
		id: string;
		name: string;
		/** Portrait thumbnail and its framing. Personas only; nothing else has art. */
		thumb?: string | null;
		focus?: string;
		/** Something OTHER than this chat already brings it, named: the row wears the word and
		 *  draws its check from it, and a press mutes it rather than doing nothing, since a
		 *  reader pointing at a row is asking about THIS story. Multi-select categories only;
		 *  nothing else has a second source. */
		held?: string;
		/** This chat took it back out. The row states that instead of who brings it: what
		 *  matters about a muted book is that it is not in this story. */
		muted?: boolean;
	}

	interface SetupCategory {
		id: CategoryId;
		label: string;
		summaryLabel?: string;
		/** What the list holds, for the search placeholder. Always plural: the field only
		 *  appears once there are at least SEARCH_FROM of them. */
		noun: string;
		/** What is in force, printed on the level 1 row. */
		value: string;
		/** This story differs from what the app would hand it now. ONE rule for every row, and
		 *  the same one the app-side notices read, so the star answers "has this story broken
		 *  away" and never "was something written here once". */
		diverged: boolean;
		/** Said when the claim names something that no longer exists, or null. The story runs
		 *  on the app's value, and this is what stops the row pretending it was never
		 *  claimed. It belongs at level 2, where the reader is deciding about this category. */
		lost: string | null;
		options: SetupOption[];
		/** What this chat claimed, so the rows can wear their checks. Empty = following the
		 *  app, or, where the category adds rather than replaces, adding nothing. */
		picked: Set<string>;
		/** Several may be claimed at once, so a press toggles one row and leaves the list open.
		 *  Such a category adds to what the app already gives this chat instead of standing in
		 *  for it, which is why it has no app row to fall back to. */
		multi: boolean;
		/** The app's own answer as its row states it, or null where the category cannot follow
		 *  the app at all (a chat is pinned to a character version from birth; there is no
		 *  unpinned state to offer).
		 *
		 *  `label` is the word for "nothing set here", and it is the SAME word the character
		 *  editor's New Chat Defaults row uses, because the two lists offer the same choice
		 *  over the same library and a reader meeting two names for it has to work out whether
		 *  they mean one thing. **Default** where nothing in the list can wear that name, and
		 *  **Global** for connections and presets, where something can and an option naming one
		 *  of the rows under it is a trap. `detail` is what that word resolves to right now,
		 *  which no row from the library can say. */
		app: { label: string; detail: string } | null;
		/** Render past the threshold as a grid of faces rather than as rows. */
		faces: boolean;
		pick: (id: string | null) => void;
	}

	let chat = $derived(chatStore.activeChat);

	// ===== Persona =====

	let personas = $derived(characterLibraryStore.personas);
	let claimedPersona = $derived(chatPersonaClaim(chat));
	let persona = $derived(chatPersonaEntry(chat));
	let personaVersions = $derived(persona ? characterLibraryStore.versionsFor(persona.id) : []);
	let claimedPersonaVersion = $derived(chatPersonaVersionClaim(chat));
	let personaVersion = $derived(claimedPersonaVersion
		? personaVersions.find(version => version.id === claimedPersonaVersion)
		: personaVersions[0]);

	// ===== Preset =====

	let claimedPreset = $derived(chatPresetClaim(chat));
	let livePreset = $derived(chatPresetId(chat));
	let preset = $derived(chatPreset(chat));
	let appPreset = $derived(presetService.getActiveEffectivePreset());

	// ===== Connection =====

	let claimedConnection = $derived(chatConnectionClaim(chat));
	let liveConnection = $derived(chatConnectionId(chat));
	let appConnection = $derived(connectionStore.connectionFor('primary'));
	let connection = $derived(
		liveConnection ? connectionStore.get(liveConnection) ?? appConnection : appConnection
	);

	// ===== Character version =====

	let entry = $derived.by(() => {
		const cid = chat?.characterId;
		if (!cid) return null;
		return characterLibraryStore.entries.find((e) => e.id === cid && e.type === 'character') ?? null;
	});
	let versions = $derived(entry ? characterLibraryStore.versionsFor(entry.id) : []);
	/** The pin names a version that is gone. Said once: the Version row reports it, and
	 *  nothing else in this panel may read the card THROUGH a pin like that. */
	let versionLost = $derived(
		!!chat?.characterVersionId && !versions.some((v) => v.id === chat.characterVersionId)
	);
	// A null pin on a versioned character reads as the active variant, which is exactly
	// what generation does with it.
	let pinnedVersionId = $derived(chat?.characterVersionId ?? entry?.activeVersionId ?? null);

	// ===== Lorebooks =====

	let books = $derived(lorebookStore.books);
	let claimedBooks = $derived(chatLorebookClaim(chat));
	let claimedBookIds = $derived(new Set(claimedBooks));
	let mutedBooks = $derived(chatMutedLorebookClaim(chat));
	let mutedBookIds = $derived(new Set(mutedBooks));
	/** The card sheet this chat PLAYS, which carries its linked books as well as its traits
	 *  (architecture/prompt-pipeline.md 3b), or null while the pin names nothing: that read
	 *  throws by design, and this panel is where a lost pin is repinned. */
	let playedCard = $derived(
		entry && !versionLost
			? characterLibraryStore.dataForVersion(entry, chat?.characterVersionId ?? null)
			: null
	);
	let characterBookIds = $derived(new Set(playedCard?.lorebookIds ?? []));
	let personaBookIds = $derived(new Set(persona?.data.lorebookIds ?? []));
	/** Everything this story actually plays with, through the one resolver the send runs, so
	 *  the row states the same set the prompt carries. */
	let booksInPlay = $derived(
		lorebookStore.booksForChat({
			cards: [...characterBookIds, ...personaBookIds],
			chat: claimedBooks,
			muted: mutedBooks
		})
	);

	/** Who brings a book if this chat had not, in the words of the door that would take it
	 *  back off again. Undefined where only this chat carries it. */
	function heldBy(book: { id: string; global?: boolean }): string | undefined {
		if (book.global) return 'Every chat';
		if (characterBookIds.has(book.id)) return 'Character';
		if (personaBookIds.has(book.id)) return 'Persona';
		return undefined;
	}

	/** Held out, as the row may say it. A mute outlives whatever brought the book (a switch
	 *  turned off, a card that unlinked it) and is inert from then on, so an id nothing brings
	 *  reads as a plain unpicked book. The press asks the same question, or a row with no mark
	 *  would answer with an unmute nothing on screen shows. */
	function isMuted(book: { id: string; global?: boolean }): boolean {
		return mutedBookIds.has(book.id) && !!heldBy(book);
	}

	// ===== The categories =====

	/** A single-claim category's picked set: the one thing it claimed, or nothing. */
	function only(id: string | null): Set<string> {
		return new Set(id ? [id] : []);
	}

	let categories = $derived.by<SetupCategory[]>(() => {
		const list: SetupCategory[] = [
			{
				id: 'persona',
				// The word the New Chat Defaults row uses for the same choice over the same
				// library, so the two lists cannot read as two different things.
				label: 'Persona',
				noun: 'personas',
				value: persona ? storyRoleName(persona.identity).trim() || 'No persona' : 'No persona',
				diverged: false,
				lost:
					claimedPersona !== null && !personas.some((p) => p.id === claimedPersona)
						? 'The persona this chat named is gone. Choose another persona.'
						: null,
				options: personas.map((p) => ({
					id: p.id,
					name: p.identity.name?.trim() || 'Unnamed persona',
					thumb: imageService.thumbnailUrl(p.identity.imageUrl),
					focus: portraitFocusStyle(p.identity.portraitFocus)
				})),
				picked: only(personas.some((p) => p.id === claimedPersona) ? claimedPersona : null),
				multi: false,
				app: null,
				faces: true,
				pick: pickPersona
			},
			{
				id: 'preset',
				label: 'Preset',
				noun: 'presets',
				// The effective name, so a renamed draft reads here as it does in Preset Controls.
				value: preset?.name ?? 'No preset',
				diverged: livePreset !== null && livePreset !== presetService.getActivePresetId(),
				lost:
					claimedPreset !== null && livePreset === null
						? "The preset this chat named is gone. It is running the app's."
						: null,
				options: presetService.getAllPresets().map((p) => ({ id: p.id, name: p.name })),
				picked: only(livePreset),
				multi: false,
				app: { label: 'Global', detail: appPreset?.name ?? 'No preset' },
				faces: false,
				pick: pickPreset
			},
			{
				id: 'connection',
				label: 'Connection',
				noun: 'connections',
				value: connection?.name ?? 'No connection',
				diverged: liveConnection !== null && liveConnection !== connectionStore.assignmentFor('primary'),
				lost:
					claimedConnection !== null && liveConnection === null
						? "The connection this chat named is gone. It is sending on the app's."
						: null,
				options: connectionStore.orderedConnections.map((c) => ({ id: c.id, name: c.name })),
				picked: only(liveConnection),
				multi: false,
				app: { label: 'Global', detail: appConnection?.name ?? 'No connection' },
				faces: false,
				pick: pickConnection
			}
		];
		if (persona && (personaVersions.length > 1 || claimedPersonaVersion && !personaVersion)) {
			list.push({
				id: 'persona-version', label: 'Persona version', summaryLabel: 'Version', noun: 'versions',
				value: personaVersion?.name ?? 'Unknown', diverged: false,
				lost: personaVersion ? null : 'Choose another persona version for this conversation.',
				options: personaVersions.map(version => ({ id: version.id, name: version.name })),
				picked: only(personaVersion?.id ?? null), multi: false, app: null, faces: false,
				pick: id => id && claimedPersona && pickPersona(claimedPersona, id)
			});
		}
		// Nothing to choose between on an unversioned character, so the row would be a drill
		// into a list of one. The old version chip hid itself the same way.
		if (versions.length > 0) {
			list.push({
				id: 'version',
				label: 'Version',
				noun: 'versions',
				value: versions.find((v) => v.id === pinnedVersionId)?.name ?? 'Unknown',
				diverged: false,
				// The one claim with no app value to fall back on, so this row says what the
				// others cannot: the story stops sending until it is repinned, which is the
				// throw the next send raises (utils/prompt-builder.ts) said before it happens.
				lost: versionLost
					? 'The version this chat was pinned to is gone. It cannot send until you pick another.'
					: null,
				options: versions.map((v) => ({ id: v.id, name: v.name })),
				picked: only(pinnedVersionId),
				multi: false,
				app: null,
				faces: false,
				pick: (id) => id && pickVersion(id)
			});
		}
		// Lorebooks add or mute books for this chat. The row needs a shelf to choose from.
		if (books.length > 0) {
			list.push({
				id: 'lorebook',
				label: 'Lorebooks',
				noun: 'lorebooks',
				// What the story really plays with, cards and globals included and mutes taken
				// out, since that is what "in force" means on every other row here. One book is
				// named; several are counted, because a row that listed them would wrap.
				value:
					booksInPlay.length === 0
						? 'No lorebooks'
						: booksInPlay.length === 1
							? booksInPlay[0].name.trim() || 'Untitled lorebook'
							: `${booksInPlay.length} books`,
				// Only what THIS chat decided, in either direction: the star says the story broke
				// away, and a book its character carries is what every chat with that character
				// gets. A mute counts, since leaving a book out is as much a break as adding one.
				diverged:
					lorebookStore.resolveLinks(claimedBooks).length > 0 ||
					lorebookStore.resolveLinks(mutedBooks).length > 0,
				// A dangling id is inert here and swept by nobody, exactly as it is on a card
				// (architecture/lorebook.md), so there is no lost claim to report.
				lost: null,
				options: sortLorebooks(books, lorebookViewPrefs.order).map((book) => ({
					id: book.id,
					name: book.name.trim() || 'Untitled lorebook',
					held: heldBy(book),
					muted: isMuted(book)
				})),
				picked: claimedBookIds,
				multi: true,
				app: null,
				faces: false,
				pick: (id) => id && pressLorebook(id)
			});
		}
		return list;
	});
	const sections = $derived(SETUP_SECTIONS.map(({ ids, ...section }) => ({
		...section,
		rows: ids.map(id => categories.find(category => category.id === id)).filter(row => row !== undefined)
	})).filter(section => section.rows.length > 0));

	/** What a custom trigger is handed: the panel's state, the press that opens and closes
	 *  it, and the two names the chip itself shows. */
	interface SetupTrigger {
		open: boolean;
		toggle: () => void;
		personaName: string;
		modelName: string;
		personaThumb: string | null | undefined;
		personaFocus: string;
		/** What the story runs on, each with a press that opens its own list. */
		quick: { id: string; label: string; value: string; icon: IconName; run: () => void }[];
		openPersona: () => void;
	}

	interface Props {
		/** Replaces the composer chip with the caller's own control, such as the mobile chat
		 *  header's title. The panel and everything in it stay this component's. */
		trigger?: Snippet<[SetupTrigger]>;
		/** The touch layout's look: grouped cards with rows a finger tall. */
		touch?: boolean;
	}

	let { trigger, touch = false }: Props = $props();

	// ===== Panel state =====

	let open = $state(false);
	let drilled = $state<CategoryId | null>(null);
	/** One category in a sheet of its own, reached from a shortcut: no level above it. Left as
	 *  it was on close, so the sheet leaves looking the way it was. */
	let solo = $state(false);
	let query = $state('');
	let panelRef = $state<HTMLDivElement | null>(null);
	let busy = $state(false);

	let active = $derived(categories.find((c) => c.id === drilled) ?? null);
	let shown = $derived.by(() => {
		if (!active) return [];
		// The library's own casing rule, not a bare lowercase: the dotted/dotless I family folds
		// together, so a name found in one list here cannot be missed in the next.
		const needle = foldForSearch(query.trim());
		if (!needle) return active.options;
		return active.options.filter((o) => foldForSearch(o.name).includes(needle));
	});
	let searchable = $derived((active?.options.length ?? 0) >= SEARCH_FROM);
	let asFaces = $derived(!!active?.faces && active.options.length > PERSONA_GRID_THRESHOLD);

	// The chip's own label names the two things a reader tracks turn to turn. It is
	// deliberately NOT derived from `categories`: a label that grew a segment per category
	// would push the composer's own controls off a narrow screen the moment one landed.
	let personaName = $derived(persona ? storyRoleName(persona.identity).trim() || 'You' : 'You');
	let modelName = $derived(connection?.model.split('/').pop() || 'No model');
	// The face, not a settings glyph: who the story is played by is what a reader tracks
	// turn to turn, and a portrait says it before the name beside it is read.
	let personaThumb = $derived(imageService.thumbnailUrl(persona?.identity.imageUrl));
	let personaFocus = $derived(portraitFocusStyle(persona?.identity.portraitFocus));

	const QUICK_ICONS: Partial<Record<CategoryId, IconName>> = { connection: 'globe', preset: 'slidersH', lorebook: 'bookOpen', version: 'users' };
	let soloVersions = $derived(solo && drilled === 'persona' ? categories.find((c) => c.id === 'persona-version') : undefined);
	function openAt(id: CategoryId) {
		solo = true;
		drilled = id;
		query = '';
		open = true;
	}
	let quick = $derived(
		(['connection', 'preset', 'lorebook', 'version'] as const).flatMap((id) => {
			// A version is only a choice where the character has more than one, or lost its own.
			if (id === 'version' && versions.length < 2 && !versionLost) return [];
			const row = categories.find((c) => c.id === id);
			return row ? [{ id, label: row.label, value: row.value, icon: QUICK_ICONS[id]!, run: () => openAt(id) }] : [];
		})
	);

	function toggle() {
		if (open) return close();
		solo = false;
		drilled = null;
		open = true;
	}

	function close() {
		open = false;
		if (!solo) drilled = null;
		query = '';
	}

	// A level change slides the panel a short way in as it fades: deeper comes in from the
	// right, back out comes in from the left, like a page turned and turned back. Only the
	// arriving level moves, and only sideways, so the panel's own height is never animated.
	// Slower than the screens: it is a step inside one panel the eye is already on.
	const LEVEL_MS = 340;
	function slideLevel(step: 1 | -1) {
		if (!panelRef || reducedMotion(panelRef) || typeof panelRef.animate !== 'function') return;
		panelRef.animate(
			[{ opacity: 0, transform: `translateX(${step * 2}rem)` }, { opacity: 1, transform: 'none' }],
			{ duration: LEVEL_MS, easing: SCREEN_EASING }
		);
	}

	async function drill(id: CategoryId) {
		drilled = id;
		query = '';
		await tick();
		slideLevel(1);
		panelRef?.querySelector<HTMLButtonElement>('.setup-back')?.focus();
	}

	async function goBack() {
		const previous = drilled;
		drilled = null;
		query = '';
		await tick();
		slideLevel(-1);
		panelRef?.querySelector<HTMLButtonElement>(`[data-category="${previous}"]`)?.focus();
	}

	// Escape steps back out of a drilled category before it closes the panel, so leaving a
	// list the reader opened by mistake costs one press and does not throw away the panel
	// with it. Marked consumed either way, per the shell Esc contract
	// (architecture/ui-shell-settings.md).
	function handleEscape(event: KeyboardEvent) {
		if (event.defaultPrevented) return;
		event.preventDefault();
		if (drilled && !solo) void goBack();
		else close();
	}

	async function pickPersona(id: string | null, versionId?: string) {
		if (!chat || busy || !id) return;
		close();
		if (id === claimedPersona && (!versionId || versionId === personaVersion?.id)) return;
		busy = true;
		try {
			await chatStore.choosePersona(chat.id, id, versionId);
		} catch (error) {
			toastStore.failed('change who you play as in this chat', error);
		} finally {
			busy = false;
		}
	}

	async function pickPreset(id: string | null) {
		if (!chat || busy) return;
		close();
		if (id === claimedPreset) return;
		busy = true;
		try {
			await chatStore.updateChatFeatureState(chat.id, { preset: id });
		} catch (error) {
			toastStore.failed('change the preset this chat is built from', error);
		} finally {
			busy = false;
		}
	}

	async function pickConnection(id: string | null) {
		if (!chat || busy) return;
		close();
		if (id === claimedConnection) return;
		busy = true;
		try {
			await chatStore.updateChatFeatureState(chat.id, { connection: id });
		} catch (error) {
			toastStore.failed('change the connection this chat sends on', error);
		} finally {
			busy = false;
		}
	}

	/**
	 * The one press that neither closes the panel nor takes the list out of the reader's hands:
	 * setting a story's lore up is a run of presses, and both a close and a busy flag would cost
	 * the second one. Every write is computed inside the store's own queue, so two presses
	 * landing in a single round trip cannot drop each other.
	 *
	 * One row, three answers, and which one it is follows from what the row already says: a book
	 * this chat added comes back off, a muted one comes back in, and one the wider setup brings
	 * is muted for this story alone. Muting a book the chat itself attached would be a second
	 * way to write the same absence, so that row detaches instead.
	 */
	async function pressLorebook(bookId: string) {
		if (!chat) return;
		const book = books.find((b) => b.id === bookId);
		const heldElsewhere = !!book && !!heldBy(book) && !claimedBookIds.has(bookId);
		try {
			if ((book && isMuted(book)) || heldElsewhere) {
				await chatStore.toggleChatLorebookMute(chat.id, bookId);
			} else {
				await chatStore.toggleChatLorebook(chat.id, bookId);
			}
		} catch (error) {
			toastStore.failed('change the lorebooks this chat carries', error);
		}
	}

	async function pickVersion(versionId: string) {
		if (!chat || busy) return;
		close();
		if (versionId === chat.characterVersionId) return;
		busy = true;
		try {
			await chatStore.setChatCharacterVersion(chat.id, versionId);
		} catch (error) {
			toastStore.failed('switch this chat to that version', error);
		} finally {
			busy = false;
		}
	}
</script>

{#if chat}
	<!-- flex, not a bare block: a block wrapper around the button would reserve baseline
	     descender space under it and float the chip above the buttons it sits beside. -->
	{#if trigger}
		{@render trigger({ open, toggle, personaName, modelName, personaThumb, personaFocus, quick, openPersona: () => openAt('persona') })}
	{:else}
	<div class="setup-chip-wrap">
		<button
			type="button"
			class={['setup-chip', { 'is-open': open }]}
			onclick={toggle}
			aria-haspopup="dialog"
			aria-expanded={open}
			aria-label={`Chat Setup · ${personaName} · ${modelName}`}
			title={`Playing as ${personaName} on ${modelName}`}
		>
			<span class="setup-chip-face">
				{#if personaThumb}
					<img src={personaThumb} alt="" style={personaFocus} />
				{:else}
					<Icon name="user" class="w-3 h-3" />
				{/if}
			</span>
			<span class="setup-chip-label">{personaName} · {modelName}</span>
		</button>
	</div>
	{/if}

		<Dialog
			{open}
			onClose={close}
			onEscape={handleEscape}
			title={solo ? active?.label : 'Chat Setup'}
			titleAlign={touch && !solo ? 'center' : 'left'}
			size="sm"
			placement={solo ? 'bottom' : 'center'}
			bare
		>
			<div class={['setup-panel', { 'is-touch': touch, 'is-solo': solo }]} bind:this={panelRef}>
				<!-- One header for both levels: the panel's title, or the category drilled into
				     and the way back out. -->
				{#if !solo}
				<div class={['setup-head', { 'is-root': !active }]}>
					{#if active}
						<!-- The whole "‹ Category" line is the way back, not just the chevron: the line
						     reads as one control, and a 22px icon alone left the name a dead spot
						     a finger landed on and nothing happened. -->
						<button type="button" class="setup-back" onclick={goBack} aria-label={`Back from ${active.label}`}>
							<Icon name="chevronLeft" class="w-3.5 h-3.5 shrink-0" />
							<span class="setup-head-label">{active.label}</span>
						</button>
					{:else}
						<!-- Setup, never "Overrides": most rows on most chats are following the app,
						     and a title naming them an override describes the state the panel is
						     usually not in. -->
						<span class="setup-head-label">Applies to this chat</span>
						<InfoTip text="Anything set here applies to this chat only. The rest follows the app." />
					{/if}
				</div>
				{/if}

				{#if !active}
					{#each sections as section, sectionIndex (section.label)}
						<section class="setup-section" aria-label={section.label}>
							<h3 class="setup-section-heading">
								<Icon name={section.icon} class="w-3.5 h-3.5 text-accent" aria-hidden="true" />
								{section.label}
							</h3>
							<div class="setup-card">
							{#each section.rows as category, rowIndex (category.id)}
								<button
									type="button"
									class="setup-summary"
									data-category={category.id}
									data-dialog-initial-focus={sectionIndex === 0 && rowIndex === 0 ? '' : undefined}
									disabled={busy}
									onclick={() => drill(category.id)}
								>
									<span class="setup-summary-label">{category.summaryLabel ?? category.label}</span>
									<span class="setup-summary-value">{category.value}</span>
									<OverrideMark
										overridden={category.diverged}
										label="Set for this chat, so the app's has no say here"
									/>
									<Icon name="chevronRight" class="w-3.5 h-3.5 setup-summary-chevron" />
								</button>
							{/each}
							</div>
						</section>
					{/each}
				{:else}
					<!-- Level 2: the same panel, one category's list. -->
					{#if active.lost}
						<p class="setup-note is-lost">{active.lost}</p>
					{/if}

					{#if searchable}
						<div class="setup-search">
							<div class="brw-search">
								<Icon name="search" class="brw-search-icon w-3.5 h-3.5" />
								<input
									type="text"
									bind:value={query}
									placeholder="Search {active.options.length} {active.noun}…"
									aria-label="Search {active.noun}"
									class="input-base"
								/>
							</div>
						</div>
					{/if}

					<!-- The app's answer and the heading over the library both sit OUTSIDE the
					     scrolling list, the same build as the New Chat Defaults picker: the two offer
					     the same choice over the same library, so scrolling forty personas must not
					     scroll either of them away in one place and not the other. The app row is
					     not one of the things being searched, so it stands down while a query is
					     typed rather than sitting unmatched inside a filtered list. -->
					{#if active.app && !query.trim()}
						{const following = $derived(active.picked.size === 0)}
						<button
							type="button"
							class={['setup-row setup-app-row', { 'is-picked': following }]}
							disabled={busy}
							onclick={() => active?.pick(null)}
						>
							<span class={['setup-check', { 'is-visible': following }]}>
								<Icon name="check" class="w-3.5 h-3.5" />
							</span>
							<span class="setup-app-main">
								<span class="setup-app-name">{active.app.label}</span>
								<span class="setup-app-detail">{active.app.detail}</span>
							</span>
						</button>
					{/if}

					<!-- Only where it separates something: under the app's own row it says the list
					     below is the chat's choices. Alone it would repeat the heading above, and a
					     touch layout already sets the app's row apart as its own card. -->
					{#if !touch && active.app && !query.trim()}
						<p class="setup-group">{active.noun}</p>
					{/if}

					<div class={['setup-list', { 'is-grid': asFaces }]}>
						{#if shown.length === 0}
							<p class="setup-note">Nothing matches that</p>
						{:else if asFaces}
							<div class="setup-grid">
								{#each shown as option (option.id)}
									{const isPicked = $derived(active.picked.has(option.id))}
									<button
										type="button"
										class={['setup-tile', { 'is-picked': isPicked }]}
										title={option.name}
										disabled={busy}
										onclick={() => active?.pick(option.id)}
									>
										<span class="setup-tile-art">
											{#if option.thumb}
												<img src={option.thumb} alt="" loading="lazy" style={option.focus} />
											{:else}
												<Icon name="user" class="w-4 h-4" />
											{/if}
										</span>
										<span class="setup-tile-name">{option.name}</span>
									</button>
								{/each}
							</div>
						{:else}
							{#each shown as option (option.id)}
								{const isPicked = $derived(active.picked.has(option.id))}
								<!-- The check is what is in force, a different question from what this chat
								     claimed: a row something else brings is in the story too, and a
								     muted one is out of it however it got there. -->
								{const inPlay = $derived((isPicked || !!option.held) && !option.muted)}
								<!-- A row that toggles announces itself as one: its check is a state the press
								     changes, not a pick that answers the panel and dismisses it. -->
								<button
									type="button"
									aria-pressed={active.multi ? inPlay : undefined}
									class={['setup-row', {
										'is-picked': isPicked && !option.muted,
										'is-held': !!option.held && !isPicked && !option.muted,
										'is-muted': option.muted
									}]}
									disabled={busy}
									onclick={() => active?.pick(option.id)}
								>
									<span class={['setup-check', { 'is-visible': inPlay }]}>
										<Icon name="check" class="w-3.5 h-3.5" />
									</span>
									{#if active.faces}
										<span class="setup-avatar">
											{#if option.thumb}
												<img src={option.thumb} alt="" loading="lazy" style={option.focus} />
											{:else}
												<Icon name="user" class="w-3 h-3" />
											{/if}
										</span>
									{/if}
									<span class="setup-row-name">{option.name}</span>
									<!-- One word, and while it is muted that word is the state rather than
									     whoever brings it: the struck name already says the rest, and two
									     words here would squeeze the name they are about. -->
									{#if option.muted}
										<span class="setup-held">Muted</span>
									{:else if option.held}
										<span class="setup-held">{option.held}</span>
									{/if}
								</button>
							{/each}
						{/if}
					</div>

					<!-- A persona's own versions have no shortcut, so they sit under the personas. -->
					{#if soloVersions}
						<p class="setup-group">{soloVersions.label}</p>
						<div class="setup-list">
							{#each soloVersions.options as option (option.id)}
								{const isPicked = $derived(soloVersions.picked.has(option.id))}
								<button type="button" class={['setup-row', { 'is-picked': isPicked }]} disabled={busy}
									onclick={() => soloVersions?.pick(option.id)}>
									<span class={['setup-check', { 'is-visible': isPicked }]}><Icon name="check" class="w-3.5 h-3.5" /></span>
									<span class="setup-row-name">{option.name}</span>
								</button>
							{/each}
						</div>
					{/if}
				{/if}
			</div>
		</Dialog>
{/if}

<style>
	.setup-panel.is-solo .setup-list,
	.setup-panel.is-solo .setup-app-row {
		background: var(--color-bg-tertiary);
	}

	.setup-panel.is-solo {
		padding-top: 0.5rem;
		padding-bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px));
	}

	.setup-chip-wrap {
		display: flex;
		min-width: var(--composer-control-size);
		max-width: 100%;
	}

	/* Height, border tier and radius are the composer's icon buttons' (InputArea), including
	   their coarse-pointer size: this chip sits in that strip and any difference reads as a
	   misalignment rather than as a different kind of control. */
	.setup-chip {
		height: var(--composer-control-size);
		min-width: 100%;
		max-width: 13rem;
		/* Tighter on the portrait's side: a circle carries its own edge, so equal padding
		   reads as a gap. */
		padding: 0 0.55rem 0 0.25rem;
		border: 1px solid var(--color-border-raised);
		border-radius: var(--radius-md);
		background: color-mix(in srgb, var(--color-bg-tertiary) 70%, transparent);
		color: var(--color-text-muted);
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		font-family: var(--font-ui);
		font-size: 0.67rem;
		font-weight: 600;
		cursor: pointer;
		transition: color 140ms ease, border-color 140ms ease;
	}

	.setup-chip:hover,
	.setup-chip.is-open {
		color: var(--color-text-primary);
		border-color: color-mix(in srgb, var(--color-accent) 34%, transparent);
	}

	.setup-chip-face {
		display: grid;
		place-items: center;
		width: 1.4rem;
		height: 1.4rem;
		flex-shrink: 0;
		border-radius: 999px;
		overflow: hidden;
		background: var(--color-bg-tertiary);
		color: var(--color-text-muted);
	}

	.setup-chip-face img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	@media (pointer: coarse) {
		.setup-chip-face {
			width: 1.8rem;
			height: 1.8rem;
		}
	}

	.setup-chip-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	@media (pointer: coarse), (max-width: 560px) {
		.setup-chip { max-width: 100%; }
	}

	@media (pointer: fine) and (width > 560px) {
		@container composer-controls (width < 18rem) {
			.setup-chip {
				width: var(--composer-control-size);
				justify-content: center;
				padding: 0;
			}

			.setup-chip-label { display: none; }
		}
	}

	/* One width for both levels: the panel's contents change, the panel does not, so a drill
	   never resizes the surface under the pointer. Wide enough for three faces per row,
	   which is what the grid needs to beat the list it replaces.
	   --brw-h is what the shared .brw-search recipe (app.css) sizes itself from; it is
	   declared on the browse container there, which this panel is not inside. */
	.setup-panel {
		width: 100%;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.375rem 0;
		--brw-h: 1.9rem;
	}

	/* ===== The header, both levels ===== */

	.setup-head {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0 0.5rem 0.35rem;
		border-bottom: 1px solid var(--color-border-subtle);
		margin-bottom: 0.35rem;
	}

	/* With no back button in front of it the title would sit short of the rows below. */
	.setup-head.is-root {
		padding-left: 0.75rem;
	}

	/* On touch the title above is centred, so its subtitle sits centred under it. */
	.setup-panel.is-touch .setup-head.is-root {
		justify-content: center;
		padding-left: 0.5rem;
	}

	.setup-head-label {
		font-family: var(--font-ui);
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-muted);
	}

	.setup-back {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 1.4rem;
		padding: 0 0.375rem 0 0.125rem;
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-text-muted);
		cursor: pointer;
		transition: background-color 120ms ease, color 120ms ease;
	}

	.setup-back:hover {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
		color: var(--color-text-primary);
	}

	.setup-back:hover .setup-head-label {
		color: inherit;
	}

	/* On touch the way back spans the header and stands a finger tall. */
	.setup-panel.is-touch .setup-head:not(.is-root) {
		padding-block: 0;
	}

	.setup-panel.is-touch .setup-back {
		flex: 1;
		min-height: 2.75rem;
		padding-inline: 0.5rem;
	}

	.setup-panel.is-touch .setup-back:active {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
	}

	/* ===== Level 1 ===== */

	.setup-section + .setup-section {
		margin-top: 0.25rem;
		padding-top: 0.28rem;
		border-top: 1px solid var(--color-border-subtle);
	}

	.setup-section-heading {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.3rem 0.75rem;
		color: var(--color-text-primary);
		font-family: var(--font-ui);
		font-size: 0.75rem;
		font-weight: 600;
	}

	.setup-summary {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.32rem 0.5rem 0.32rem 0.75rem;
		border: 0;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 0.76rem;
		text-align: left;
		cursor: pointer;
		transition: background-color 120ms ease, color 120ms ease;
	}

	.setup-summary:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
		color: var(--color-text-primary);
	}

	.setup-summary-label {
		flex-shrink: 0;
		width: 4.125rem;
		color: var(--color-text-muted);
		font-size: 0.72rem;
	}

	/* The value takes whatever is left and truncates. The row never wraps: a two-line row
	   would make the summary's height depend on the names in it, which is the property the
	   whole panel is built to keep. */
	.setup-summary-value {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--color-text-primary);
		font-weight: 600;
	}

	.setup-summary :global(.setup-summary-chevron) {
		flex-shrink: 0;
		color: var(--color-text-muted);
	}

	/* The card is only a box on touch; in the popover its rows sit straight in the
	   section, as they always have. */
	.setup-card {
		display: contents;
	}

	/* ===== Level 1 on the touch layout =====
	   Settings-style grouped cards, as in the mockup: a small uppercase heading over each
	   section, its rows in one rounded card, each row a name on the left and the current
	   choice on the right. Only the root's look changes; the header and level 2 keep
	   their own. */

	.setup-panel.is-touch .setup-section {
		margin: 0;
		padding: 0 1rem;
		border-top: 0;
	}

	.setup-panel.is-touch .setup-section + .setup-section {
		margin-top: 0.875rem;
	}

	.setup-panel.is-touch .setup-section:last-child {
		padding-bottom: 1rem;
	}

	.setup-panel.is-touch .setup-section-heading {
		gap: 0.375rem;
		padding: 0.375rem 0.25rem;
		color: var(--color-text-muted);
		font-size: 0.6875rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}

	.setup-panel.is-touch .setup-section-heading :global(svg) {
		width: 0.75rem;
		height: 0.75rem;
		color: var(--color-text-muted);
	}

	.setup-panel.is-touch .setup-card {
		display: block;
		overflow: hidden;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
	}

	.setup-panel.is-touch .setup-summary {
		gap: 0.5rem;
		min-height: 2.875rem;
		padding: 0 0.75rem 0 0.875rem;
		font-size: 0.875rem;
	}

	.setup-panel.is-touch .setup-summary + .setup-summary {
		border-top: 1px solid var(--color-border-subtle);
	}

	.setup-panel.is-touch .setup-summary-label {
		flex: 1 0 auto;
		width: auto;
		color: var(--color-text-primary);
		font-size: 0.875rem;
		font-weight: 600;
	}

	.setup-panel.is-touch .setup-summary-value {
		flex: 0 1 auto;
		text-align: right;
		color: var(--color-text-muted);
		font-size: 0.8125rem;
		font-weight: 400;
	}

	/* ===== Level 2 on the touch layout =====
	   The panel hugs its list instead of taking the full allowance: a list of two lorebooks
	   would otherwise sit over a screen of empty panel. The list takes what is left under the
	   header and search, up to the panel's own cap, and only it scrolls. Rows get the root's
	   card and touch height, the app's answer a card of its own above them. */

	.setup-panel.is-touch {
		display: flex;
		flex-direction: column;
	}

	.setup-panel.is-touch > :global(*) {
		flex-shrink: 0;
	}

	.setup-panel.is-touch .setup-search {
		padding: 0.25rem 1rem 0.625rem;
	}

	.setup-panel.is-touch .setup-note {
		padding: 0.25rem 1.25rem 0.5rem;
		font-size: 0.75rem;
	}

	.setup-panel.is-touch .setup-group {
		padding: 0.625rem 1.25rem 0.375rem;
		font-size: 0.6875rem;
		letter-spacing: 0.06em;
	}

	.setup-panel.is-touch .setup-list {
		flex: 0 1 auto;
		min-height: 0;
		max-height: none;
		margin: 0 1rem 1rem;
		overscroll-behavior: contain;
	}

	.setup-panel.is-touch .setup-list,
	.setup-panel.is-touch .setup-app-row {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-bg-tertiary);
	}

	.setup-panel.is-touch .setup-row {
		gap: 0.625rem;
		min-height: 2.875rem;
		padding: 0.5rem 0.875rem 0.5rem 0.75rem;
		font-size: 0.875rem;
	}

	.setup-panel.is-touch .setup-list .setup-row + .setup-row {
		border-top: 1px solid var(--color-border-subtle);
	}

	/* Following the app is a different kind of answer from naming one of the list, so it
	   stands apart, by the same gap that parts the root's sections. */
	.setup-panel.is-touch .setup-app-row {
		width: auto;
		align-items: center;
		margin: 0 1rem 0.875rem;
		padding-block: 0.625rem;
	}

	.setup-panel.is-touch .setup-app-detail {
		font-size: 0.75rem;
	}

	.setup-panel.is-touch .setup-check {
		width: 1rem;
	}

	.setup-panel.is-touch .setup-avatar {
		width: 1.75rem;
		height: 1.75rem;
	}

	/* Same column width as the popover's grid, so a phone keeps its five faces a row. */
	.setup-panel.is-touch .setup-grid {
		gap: 0.25rem;
		padding: 0.5rem 0.25rem;
	}

	.setup-panel.is-touch .setup-tile {
		gap: 0.4rem;
		padding: 0.5rem 0.25rem;
		font-size: 0.75rem;
	}

	.setup-panel.is-touch .setup-tile-art {
		width: 3rem;
		height: 3rem;
	}

	/* ===== Level 2 ===== */

	.setup-search {
		padding: 0 0.5rem 0.35rem;
	}

	.setup-note {
		padding: 0.15rem 0.75rem 0.35rem;
		font-family: var(--font-ui);
		font-size: 10px;
		line-height: 1.4;
		color: var(--color-text-muted);
	}

	/* A claim naming something deleted, in the colour the New Chat Defaults row says the same
	   thing in: one state, one reading, wherever the reader meets it. */
	.setup-note.is-lost {
		color: var(--color-warning);
	}

	/* The header and the search field sit outside this, so both stay put while the list
	   scrolls under them. */
	.setup-list {
		max-height: 15rem;
		overflow-y: auto;
	}

	.setup-list.is-grid {
		max-height: 18rem;
	}

	.setup-row {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.35rem 0.65rem 0.35rem 0.5rem;
		border: 0;
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 0.76rem;
		text-align: left;
		cursor: pointer;
		transition: background-color 120ms ease, color 120ms ease;
	}

	.setup-row:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
		color: var(--color-text-primary);
	}

	.setup-row.is-picked {
		color: var(--color-text-primary);
		font-weight: 600;
	}

	/* Above the rule and away from the group under it: the separation is what says this row is
	   not one of them. Same recipe as the New Chat Defaults picker's own app row. */
	.setup-app-row {
		align-items: flex-start;
		padding-bottom: 0.45rem;
		margin-bottom: 0.25rem;
		border-bottom: 1px solid color-mix(in srgb, var(--color-border-subtle) 60%, transparent);
	}

	.setup-app-main {
		display: flex;
		flex-direction: column;
		gap: 0.05rem;
		min-width: 0;
	}

	.setup-app-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* What the app is answering with right now. A row from the library can never carry this,
	   which is the whole point of drawing it. */
	.setup-app-detail {
		font-size: 0.68rem;
		color: var(--color-text-muted);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Left edge shared with the rows it labels and with the search field above them, which is
	   0.5rem here rather than the panel's own 0.75rem gutter. */
	.setup-group {
		padding: 0.15rem 0.5rem 0.2rem;
		font-family: var(--font-ui);
		font-size: 0.64rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-muted);
	}

	/* The mark pops in with a slight overshoot as a choice lands, and fades out as it moves
	   off; visibility follows the fade so a hidden mark is never in the way. */
	.setup-check {
		width: 0.9rem;
		flex-shrink: 0;
		display: inline-flex;
		color: var(--color-accent);
		visibility: hidden;
		opacity: 0;
		transform: scale(0.5);
		transition: opacity 220ms ease, transform 220ms ease, visibility 0s linear 220ms;
	}

	.setup-check.is-visible {
		visibility: visible;
		opacity: 1;
		transform: none;
		transition: opacity 240ms ease, transform 420ms cubic-bezier(0.34, 1.56, 0.64, 1), visibility 0s;
	}

	.setup-avatar {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		flex-shrink: 0;
		border-radius: 999px;
		overflow: hidden;
		background: var(--color-bg-tertiary);
		color: var(--color-text-muted);
	}

	.setup-avatar img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.setup-row-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* A row held by something other than this chat: checked, because it really is in the
	   story, and quiet, because this story is not what put it there. */
	.setup-row.is-held {
		color: var(--color-text-muted);
	}

	.setup-row.is-held .setup-check {
		color: var(--color-text-muted);
	}

	/* Taken out of this story. The strike is the state: an unchecked row says only that this
	   chat did not add the book, while a struck one says the chat decided against it. */
	.setup-row.is-muted .setup-row-name {
		text-decoration: line-through;
		text-decoration-thickness: 1px;
		color: var(--color-text-muted);
	}

	/* Who holds it, in the word for the door that would take it back off, or the word for
	   what this chat did to it. */
	.setup-held {
		flex-shrink: 0;
		font-size: 0.64rem;
		color: var(--color-text-muted);
	}

	/* The grid needs room for three faces per row; below that it reads as a worse list.
	   auto-fill keeps it honest if the panel is ever clamped narrower. */
	.setup-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(4.6rem, 1fr));
		gap: 0.25rem;
		padding: 0.15rem 0.5rem;
	}

	.setup-tile {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
		padding: 0.4rem 0.25rem;
		border: 0;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-family: var(--font-ui);
		font-size: 0.66rem;
		cursor: pointer;
		transition: background-color 120ms ease, color 120ms ease;
	}

	.setup-tile:hover:not(:disabled) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
		color: var(--color-text-primary);
	}

	.setup-tile.is-picked {
		color: var(--color-text-primary);
		font-weight: 600;
	}

	.setup-tile-art {
		display: grid;
		place-items: center;
		width: 2.6rem;
		height: 2.6rem;
		border-radius: 999px;
		overflow: hidden;
		background: var(--color-bg-tertiary);
		color: var(--color-text-muted);
	}

	.setup-tile-art img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	/* The picked mark is a ring on the portrait, not a check badge: a badge would be clipped
	   by the circle's own overflow, and the ring survives a dark thumbnail. */
	.setup-tile.is-picked .setup-tile-art {
		box-shadow: 0 0 0 2px var(--color-accent);
	}

	.setup-tile-name {
		width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: center;
	}

	/* A touch has no hover, so a pressed row answers with the hover wash at once. */
	.setup-summary:active:not(:disabled),
	.setup-row:active:not(:disabled),
	.setup-tile:active:not(:disabled) {
		background: color-mix(in srgb, var(--color-bg-tertiary) 85%, transparent);
		transition-duration: 0s;
	}
</style>
