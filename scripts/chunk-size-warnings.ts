import { Buffer } from 'node:buffer';
import { brotliCompressSync, constants } from 'node:zlib';
import type { Plugin } from 'vite';
import { collectBootAssets } from './boot-assets.ts';

interface BuildFile {
	type: string;
	fileName: string;
	code?: string;
	source?: string | Uint8Array;
	modules?: Record<string, unknown>;
}

const APPLICATION_LIMIT_KB = 500;
// These lazy vocabulary payloads are currently about 951 and 2,014 kB. Keep finite
// budgets so an unexpected increase still warns, without treating their data as app code.
const VOCABULARY_LIMITS = { cl100k_base: 1100, o200k_base: 2300 } as const;

function vocabularyBudget(ids: string[]): number | null {
	if (!ids.length || ids.some(id => !id.includes('/node_modules/gpt-tokenizer/'))) return null;
	const families = Object.keys(VOCABULARY_LIMITS).filter(family =>
		ids.some(id => id.endsWith(`/encoding/${family}.js`)));
	// Mixed application code or merged vocabularies must retain the normal warning.
	return families.length === 1 ? VOCABULARY_LIMITS[families[0] as keyof typeof VOCABULARY_LIMITS] : null;
}

export function oversizedChunks(bundle: Record<string, BuildFile>) {
	return Object.values(bundle).flatMap(file => {
		if (file.type !== 'chunk' || typeof file.code !== 'string') return [];
		const ids = Object.keys(file.modules ?? {}).map(id => id.replaceAll('\\', '/').split('?')[0]);
		const vocabularyLimit = vocabularyBudget(ids);
		const limitKB = vocabularyLimit ?? APPLICATION_LIMIT_KB;
		const sizeKB = Buffer.byteLength(file.code, 'utf8') / 1000;
		return sizeKB > limitKB ? [{ fileName: file.fileName, sizeKB, limitKB, vocabulary: vocabularyLimit !== null }] : [];
	});
}

// Everything the app downloads before it can open (scripts/boot-assets.ts), measured the
// way the server sends it: brotli, as the adapter precompresses it. About 290 kB at the
// time of writing; one more chunk-sized dependency on the boot path should trip it.
// The raw size is what the phone parses, the compressed size what it downloads.
export const BOOT_LIMITS_KB = { raw: 1250, brotli: 340 } as const;
const COMPRESSIBLE = /\.(?:js|css|html|json|svg)$/;

function bytesOf(file: BuildFile): Uint8Array {
	if (typeof file.code === 'string') return Buffer.from(file.code, 'utf8');
	if (typeof file.source === 'string') return Buffer.from(file.source, 'utf8');
	return file.source ?? new Uint8Array();
}

/** Raw and brotli size of the boot payload. Already-compressed formats (fonts, images)
 * count at their own size, as the adapter leaves them alone too. */
export function bootPayloadKB(bundle: Record<string, BuildFile>, assets = collectBootAssets(bundle as never)) {
	let raw = 0, brotli = 0;
	for (const asset of assets) {
		const file = bundle[asset.replace(/^\//, '')];
		if (!file) continue;
		const bytes = bytesOf(file);
		raw += bytes.byteLength;
		brotli += COMPRESSIBLE.test(file.fileName)
			? brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } }).byteLength
			: bytes.byteLength;
	}
	return { rawKB: raw / 1000, brotliKB: brotli / 1000, files: assets.length };
}

/** Over-budget findings for the client bundle, as messages. */
export function sizeBudgetFindings(bundle: Record<string, BuildFile>, boot = bootPayloadKB(bundle)): string[] {
	const findings = oversizedChunks(bundle).map(chunk =>
		`${chunk.vocabulary ? 'Tokenizer vocabulary' : 'Application JavaScript'} exceeds its size budget: ${chunk.fileName} (${chunk.sizeKB.toFixed(2)} kB; budget ${chunk.limitKB} kB).`);
	if (boot.rawKB > BOOT_LIMITS_KB.raw || boot.brotliKB > BOOT_LIMITS_KB.brotli) {
		findings.push(`The boot payload (${boot.files} files) exceeds its size budget: ${boot.rawKB.toFixed(1)} kB raw, ${boot.brotliKB.toFixed(1)} kB brotli; budget ${BOOT_LIMITS_KB.raw} kB raw, ${BOOT_LIMITS_KB.brotli} kB brotli.`);
	}
	return findings;
}

/** Replace Vite's single generic chunk threshold with per-payload budgets, plus one for
 * the boot payload. Locally they warn; with CHUNGUS_STRICT_SIZE_BUDGETS=1 (set in CI)
 * they fail the build, so a regression cannot reach main by scrolling past a warning.
 * All other build warnings and errors keep their normal path. */
export function chunkSizeWarnings(): Plugin {
	let minified = true;
	return {
		name: 'chungus-chunk-size-warnings',
		apply: 'build',
		config() { return { build: { chunkSizeWarningLimit: Number.POSITIVE_INFINITY } }; },
		configResolved(config) { minified = Boolean(config.build.minify); },
		generateBundle(_options, bundle) {
			// SvelteKit also builds the server and service worker. Match the client
			// entry graph, just like the offline boot manifest, rather than warning on those.
			if (!minified || !Object.values(bundle).some(file => file.type === 'chunk' && file.fileName.includes('/immutable/entry/'))) return;
			const boot = bootPayloadKB(bundle);
			this.info(`Boot payload: ${boot.files} files, ${boot.rawKB.toFixed(1)} kB raw, ${boot.brotliKB.toFixed(1)} kB brotli (budget ${BOOT_LIMITS_KB.raw} / ${BOOT_LIMITS_KB.brotli} kB).`);
			const findings = sizeBudgetFindings(bundle, boot);
			if (!findings.length) return;
			if (process.env.CHUNGUS_STRICT_SIZE_BUDGETS === '1') this.error(findings.join('\n'));
			for (const finding of findings) this.warn(finding);
		}
	};
}
