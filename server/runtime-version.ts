/** Floor shared by startup and portable packaging: the runtime the Android app ships. */
export const MINIMUM_BUN_VERSION = '1.5.0';

export function unsupportedBunReason(version: string | undefined): string | null {
	// Require a stable release. Build metadata is allowed; canary/prerelease builds
	// do not establish that the minimum is met.
	const match = version?.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i);
	const current = match?.slice(1, 4).map(Number);
	const minimum = MINIMUM_BUN_VERSION.split('.').map(Number);
	if (current?.every(Number.isSafeInteger)) {
		for (let i = 0; i < minimum.length; i++) {
			if (current[i] > minimum[i]) return null;
			if (current[i] < minimum[i]) break;
			if (i === minimum.length - 1) return null;
		}
	}
	return [
		`ChungusHub requires stable Bun ${MINIMUM_BUN_VERSION} or newer; detected ${version ? `Bun ${version}` : 'a runtime other than Bun'}.`,
		'It is the version ChungusHub is tested with, and it carries the HTTP, TLS and DNS security fixes of Bun 1.4.5.',
		'Update the Bun executable used by your service or launcher, then restart. Portable servers must be rebuilt with that Bun runtime.'
	].join('\n');
}
