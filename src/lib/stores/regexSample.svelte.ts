/**
 * The regex tester's sample text, kept between visits.
 *
 * It is scratch text the reader types to try a pattern against, shared by the Regex page and
 * a preset's carried-regex editor, so it lives in one place. Per device (localStorage), not on
 * the settings spine: it is a working note, not a preference worth following the reader around.
 * A reader who never typed one gets the seed, and clearing the box back to empty is kept as
 * empty rather than snapping to the seed.
 */
import { REGEX_TESTER_SEED } from '#lib/utils/regex-rules.ts';

const KEY = 'chungus.regexSample';

function read(): string {
	try {
		return localStorage.getItem(KEY) ?? REGEX_TESTER_SEED;
	} catch {
		return REGEX_TESTER_SEED;
	}
}

class RegexSample {
	#text = $state(read());
	#timer: ReturnType<typeof setTimeout> | undefined;

	get text(): string {
		return this.#text;
	}

	set text(value: string) {
		this.#text = value;
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => {
			try {
				localStorage.setItem(KEY, value);
			} catch {
				/* storage full or blocked: the sample just won't outlive the tab */
			}
		}, 300);
	}
}

export const regexSample = new RegexSample();
