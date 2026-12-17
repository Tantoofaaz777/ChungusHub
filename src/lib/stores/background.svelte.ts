/**
 * The workspace background in force.
 *
 * Which image (a /files/-relative path, bundled default or user upload) backs the
 * workspace, plus its readability knobs (dim + blur). Two places hold one, the app-wide
 * setting and the open chat's own scene (stores/chatScene.svelte.ts), and `config` is
 * whichever is in force: the picker and the sliders on Settings → Interface edit exactly
 * what is on screen. Renders at the bottom of Workspace.svelte.
 */
import {
	BurstSettingWriter,
	readSetting,
	reloadSettings,
	registerSettingsReload
} from '#lib/services/syncedSetting.ts';
import { fileUrl } from '#lib/services/transport.ts';
import type { BackgroundConfig } from '#lib/types/background.ts';
import { DEFAULT_BACKGROUND, normalizeBackgroundConfig } from '#lib/types/background.ts';
import { chatSceneStore } from '#lib/stores/chatScene.svelte.ts';
import { chatStore } from '#lib/stores/chat.svelte.ts';
import { chatCastStore } from '#lib/stores/chatCast.svelte.ts';
import { uiStore } from '#lib/stores/ui.svelte.ts';
import { viewport } from '#lib/stores/viewport.svelte.ts';

const SETTINGS_KEY = 'backgroundConfig';

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.max(min, Math.min(max, value));
}

class BackgroundStore {
	/** The app-wide background: what every chat without a scene of its own wears. */
	private appConfig = $state<BackgroundConfig>({ ...DEFAULT_BACKGROUND });

	/** Dim and blur are dragged, so the writes come in bursts. */
	private writer = new BurstSettingWriter<BackgroundConfig>(SETTINGS_KEY);

	/** The avatar switch is app-wide and wins over everything: while it is on there is no
	 *  chat scene in force, no chosen picture and no home-screen picture, only the open
	 *  chat's character, wearing the app-wide dim and blur. */
	avatarMode = $derived(this.appConfig.useAvatar);

	config = $derived(this.avatarMode ? this.appConfig : (chatSceneStore.active?.background ?? this.appConfig));

	/** The open chat's lead character's avatar, keyed on the chat ON SCREEN like the scene
	 *  is, so the picture and the story arrive together. Null on the home screen: the
	 *  story stays loaded under it, but nobody is looking at that character there. */
	private avatarPath = $derived.by((): string | null => {
		if (uiStore.welcomeOpen) return null;
		const chatId = chatStore.currentChatState?.chat?.id;
		if (!chatId) return null;
		return chatCastStore.charactersForChat(chatId)[0]?.imageUrl || null;
	});

	/** Resolved image URL, or null when no background is set. In avatar mode that is the
	 *  character's avatar or nothing at all. Phones keep the picture inside the chat:
	 *  their home screen has none. */
	url = $derived.by((): string | null => {
		if (viewport.isMobile && uiStore.welcomeOpen) return null;
		const path = this.avatarMode ? this.avatarPath : this.config.path;
		return path ? fileUrl(path) : null;
	});

	async initialize(): Promise<void> {
		this.appConfig = normalizeBackgroundConfig(await readSetting<unknown>(SETTINGS_KEY, null));
		registerSettingsReload(() => this.syncReload());
	}

	async syncReload(): Promise<void> {
		await reloadSettings([SETTINGS_KEY], () => readSetting<unknown>(SETTINGS_KEY, null), raw => {
			const next = normalizeBackgroundConfig(raw);
			// A write still owed is newer than anything the server can hand back.
			if (this.writer.busy) return;
			this.appConfig = next;
		});
	}

	/** Land a whole background on whichever scene is in force. */
	private write(next: BackgroundConfig): void {
		const chatScene = this.avatarMode ? null : chatSceneStore.active;
		if (chatScene) {
			chatSceneStore.write({ ...chatScene, background: next });
			return;
		}
		this.appConfig = next;
		this.writer.write(next);
	}

	setBackground(path: string | null): void {
		this.write({ ...this.config, path });
	}

	/** Always the app-wide config, whichever scope the sliders were editing: a chat's own
	 *  scene never carries this switch. */
	setUseAvatar(useAvatar: boolean): void {
		const next = { ...this.appConfig, useAvatar };
		this.appConfig = next;
		this.writer.write(next);
	}

	setDim(dim: number): void {
		this.write({ ...this.config, dim: clampNumber(dim, 0, 0.9, this.config.dim) });
	}

	setBlur(blur: number): void {
		this.write({ ...this.config, blur: clampNumber(blur, 0, 24, this.config.blur) });
	}
}

export const backgroundStore = new BackgroundStore();
