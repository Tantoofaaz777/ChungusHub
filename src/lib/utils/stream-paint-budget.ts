/**
 * How often a streaming reply may repaint, from what its repaints actually cost.
 *
 * Each repaint turns the WHOLE reply so far into sanitized HTML (marked, the dialogue
 * highlighter, DOMPurify), so its cost grows with the reply. Measured on a desktop, a
 * 20,000-character reply costs about 12 ms per repaint; a phone is several times slower and
 * would spend more than the fixed 50 ms interval on every repaint, leaving the main thread
 * nothing for scrolling or typing. Rendering only the changed tail is not an option: the
 * dialogue highlighter and the folding panels both span paragraphs, so a piecewise render
 * would not be the same HTML as the settled turn.
 *
 * So the interval follows the cost instead: repaints may take at most a quarter of the
 * main thread (interval = 4 × recent cost), never faster than {@link MIN_INTERVAL_MS} and
 * never slower than {@link MAX_INTERVAL_MS}, so text still visibly flows. A desktop and any
 * short reply stay at the old 50 ms; only an expensive repaint is spaced out.
 *
 * Costs reported within one task (the reply body and its reasoning render in the same
 * flush) are summed into one repaint before they join the running average.
 */

export const MIN_INTERVAL_MS = 50;
export const MAX_INTERVAL_MS = 250;
/** Repaints may use at most 1 / SHARE of the main thread. */
const SHARE = 4;
/** Weight of the newest repaint in the running average. */
const SMOOTHING = 0.3;

export type Defer = (run: () => void) => void;
const nextTask: Defer = (run) => { setTimeout(run, 0); };

export class PaintBudget {
	private average = 0;
	private pending = 0;
	private committing = false;

	constructor(private defer: Defer = nextTask) {}

	/** Report the cost of one piece of a repaint, in milliseconds. */
	record(ms: number): void {
		if (!(ms >= 0)) return;
		this.pending += ms;
		if (this.committing) return;
		this.committing = true;
		this.defer(() => {
			this.committing = false;
			const cost = this.pending;
			this.pending = 0;
			this.average = this.average === 0 ? cost : this.average + SMOOTHING * (cost - this.average);
		});
	}

	/** The interval to wait before the next repaint. */
	delay(): number {
		return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(this.average * SHARE)));
	}

	/** A new reply starts cheap again: its first repaints are short. */
	reset(): void {
		this.average = 0;
		this.pending = 0;
	}
}

/** The one budget the live reply's repaints share. */
export const streamPaintBudget = new PaintBudget();

/** Run a repaint step and charge its cost to the live reply's budget. */
export function timedForStream<T>(work: () => T): T {
	const start = performance.now();
	try {
		return work();
	} finally {
		streamPaintBudget.record(performance.now() - start);
	}
}
