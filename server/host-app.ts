/**
 * For an app that hosts this server inside itself (the Android `local` build).
 *
 * A port on 127.0.0.1 is shared by every app on a phone, and loopback is trusted with no
 * password. So the hosting app makes a secret per start, hands it over in `CHUNGUS_APP_TOKEN`
 * and sets it as a cookie in its own WebView; every request without it is refused.
 * Unset, which is every other install, nothing changes.
 */
import { timingSafeEqual } from 'node:crypto';

export const APP_COOKIE = 'chungus_app';

export function fromHostApp(cookieHeader: string | null, token = process.env.CHUNGUS_APP_TOKEN): boolean {
	if (!token) return true;
	const expected = Buffer.from(token);
	return (cookieHeader ?? '').split(';').some((pair) => {
		const at = pair.indexOf('=');
		if (at < 0 || pair.slice(0, at).trim() !== APP_COOKIE) return false;
		const given = Buffer.from(pair.slice(at + 1).trim());
		return given.length === expected.length && timingSafeEqual(given, expected);
	});
}
