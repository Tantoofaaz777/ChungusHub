/** A background the user uploaded: the only kind there is, as none ship with the app. */
export interface BackgroundEntry {
	path: string;
	name: string;
	/** Present when a dedicated thumbnail is available for the picker. */
	previewPath?: string;
}
