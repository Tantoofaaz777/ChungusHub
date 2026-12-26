/**
 * Prepare what the Android app needs inside the APK to run the server on the phone:
 *
 *   android/app/src/local/assets/server.zip    server bundle, built client, default characters
 *   android/app/src/local/jniLibs/arm64-v8a/libbun.so   the official Bun build for Android
 *
 * Run: bun scripts/android-local.ts, then `gradlew :app:assembleRelease` in android/.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';

const BUN_URL = 'https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-aarch64-android.zip';
const BUN_SHA256 = '9610f78e357d65578f6ce79f0737c8b7ac9e4f0388df43f9986da330b58552df';

const root = process.cwd();
const target = join(root, 'android', 'app', 'src', 'local');
const cache = join(root, 'dist', 'android-local');
const assets = join(target, 'assets');
const libs = join(target, 'jniLibs', 'arm64-v8a');
for (const dir of [cache, assets, libs]) mkdirSync(dir, { recursive: true });

function run(cmd: string[]): void {
	const p = Bun.spawnSync(cmd, { stdout: 'inherit', stderr: 'inherit', cwd: root });
	if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed (exit ${p.exitCode})`);
}

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

// 1. Client and server.
run([process.execPath, 'run', 'build']);
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const bundle = join(cache, 'server.js');
run([process.execPath, 'build', 'server/index.ts', '--target=bun', '--define', `CHUNGUS_VERSION=${JSON.stringify(version)}`, '--outfile', bundle]);

// 2. One zip, because aapt drops asset folders whose name starts with "_" (SvelteKit's _app).
const zip = new yazl.ZipFile();
function addTree(dir: string, prefix: string): void {
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) addTree(path, `${prefix}${name}/`);
		else zip.addFile(path, `${prefix}${name}`);
	}
}
zip.addFile(bundle, 'server.js');
addTree(join(root, 'build'), 'build/');
addTree(join(root, 'defaults', 'characters'), 'defaults/characters/');
zip.end();
await pipeline(zip.outputStream, createWriteStream(join(assets, 'server.zip')));
// The app unpacks again only when this changes.
writeFileSync(join(assets, 'server.version'), sha256(join(assets, 'server.zip')));

// 3. Bun for Android.
const bunZip = join(cache, 'bun-android.zip');
if (!existsSync(bunZip) || sha256(bunZip) !== BUN_SHA256) {
	console.log(`Downloading ${BUN_URL}`);
	const response = await fetch(BUN_URL);
	if (!response.ok) throw new Error(`Bun download failed: ${response.status}`);
	writeFileSync(bunZip, new Uint8Array(await response.arrayBuffer()));
	if (sha256(bunZip) !== BUN_SHA256) throw new Error('The downloaded Bun does not match the pinned SHA-256.');
}
await new Promise<void>((resolve, reject) => {
	yauzl.open(bunZip, { lazyEntries: true }, (error, archive) => {
		if (error) return reject(error);
		archive.on('end', () => reject(new Error('The Bun zip holds no "bun" binary.')));
		archive.on('entry', (entry) => {
			if (!entry.fileName.endsWith('/bun')) return archive.readEntry();
			archive.openReadStream(entry, (streamError, stream) => {
				if (streamError) return reject(streamError);
				// Named like a library so Android installs it where it may be executed.
				pipeline(stream, createWriteStream(join(libs, 'libbun.so'))).then(resolve, reject);
			});
		});
		archive.readEntry();
	});
});
// Android refuses to install an APK that has native code but none for the phone's processor.
// These placeholders keep the other phones installable; the app finds no Bun there and only
// offers to connect to a server.
for (const abi of ['armeabi-v7a', 'x86', 'x86_64']) {
	mkdirSync(join(target, 'jniLibs', abi), { recursive: true });
	writeFileSync(join(target, 'jniLibs', abi, 'libplaceholder.so'), '');
}
console.log('Android local payload ready.');
