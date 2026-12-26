/**
 * Tells a hosting app (see host-app.ts) when a generation is in flight, so it can keep the
 * phone's CPU awake for exactly that long. The app reads these lines from our output.
 * Every start is announced, not just the first: the app puts a time limit on its wake lock
 * and each announcement renews it.
 */
export const BUSY_LINE = '[host] generating';
export const IDLE_LINE = '[host] idle';

let running = 0;

export async function whileGenerating<T>(
	run: () => Promise<T>,
	hosted = Boolean(process.env.CHUNGUS_APP_TOKEN),
	say: (line: string) => void = console.log
): Promise<T> {
	if (!hosted) return run();
	running++;
	say(BUSY_LINE);
	try {
		return await run();
	} finally {
		if (--running === 0) say(IDLE_LINE);
	}
}
