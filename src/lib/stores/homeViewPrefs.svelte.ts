/**
 * How Home draws what there is to resume: the list of chats, or a grid of the characters
 * behind them. Rides the settings spine like the browse-view prefs, so it survives a reload
 * and follows the user to their other devices.
 */
import { readSetting, writeSetting, registerSettingsReload, reloadSettings } from '#lib/services/syncedSetting.ts';

export type HomeView = 'list' | 'grid';

const SETTINGS_KEY = 'homeView';

class HomeViewPrefs {
	mode = $state<HomeView>('list');

	async initialize(): Promise<void> {
		await this.syncReload();
		registerSettingsReload(() => this.syncReload());
	}

	async syncReload(): Promise<void> {
		await reloadSettings([SETTINGS_KEY], () => readSetting<unknown>(SETTINGS_KEY, null), raw => {
			this.mode = raw === 'grid' ? 'grid' : 'list';
		});
	}

	setMode(mode: HomeView): void {
		this.mode = mode;
		writeSetting(SETTINGS_KEY, mode);
	}
}

export const homeViewPrefs = new HomeViewPrefs();
