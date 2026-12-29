/**
 * What the phone's launch card fetches beyond the app's own data: the code of the screens
 * under the top bar and the pictures their first pages draw, so a first tap finds both there.
 * A wait with a ceiling: a slow network or a large library must not hold the app back, so
 * whatever is still missing at the cap goes on loading behind the workspace.
 */

/** How long the launch card may stand in all, counted from the page's start. */
export const LAUNCH_CAP_MS = 6000;
/** Fewer than the browser's connections to one origin, so the screens are not starved. */
export const WARM_PARALLEL = 4;
/** How many items of each Library shelf have their picture fetched and held: its first page at
 *  the default size. The rest load as a list reaches them, so a large library costs no more. */
export const WARM_PER_SHELF = 50;

/** The head of every shelf, each handed over in the order it shows its items. */
export function shelfHeads<T>(shelves: readonly (readonly T[])[]): T[] {
	return shelves.flatMap((shelf) => shelf.slice(0, WARM_PER_SHELF));
}

/** Settles when all of the work has, or after `ms`. A failure counts as settled. */
export function within(ms: number, work: readonly Promise<unknown>[]): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, Math.max(0, ms));
		void Promise.allSettled(work).then(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/** Held for the life of the page. A picture let go of is dropped from memory, and the screen
 *  that draws it later has to load it again, on the tap that opens it. */
const held: HTMLImageElement[] = [];

function fetchImage(url: string): Promise<void> {
	return new Promise((resolve) => {
		const image = new Image();
		held.push(image);
		image.onload = image.onerror = () => resolve();
		image.src = url;
	});
}

/** Asks for each address once, in the order given, a few at a time. */
export async function warmThumbnails(
	urls: readonly string[],
	load: (url: string) => Promise<unknown> = fetchImage
): Promise<void> {
	const queue = [...new Set(urls)];
	let next = 0;
	async function worker() {
		while (next < queue.length) await load(queue[next++]).catch(() => undefined);
	}
	await Promise.all(Array.from({ length: Math.min(WARM_PARALLEL, queue.length) }, worker));
}
