import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_VERTEX_CREDENTIAL_BYTES } from '../shared/vertex';
import { resolveDataDir } from './config';

export const VERTEX_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface VertexServiceAccount {
	projectId: string;
	clientEmail: string;
	privateKey: string;
}

export function parseVertexServiceAccount(source: unknown): VertexServiceAccount {
	if (typeof source !== 'string' || Buffer.byteLength(source) > MAX_VERTEX_CREDENTIAL_BYTES) {
		throw new Error('Choose a Google service account JSON file up to 64 KiB.');
	}
	let value: unknown;
	try { value = JSON.parse(source.replace(/^\uFEFF/, '')); }
	catch { throw new Error('The service account file must contain valid JSON.'); }
	if (!value || typeof value !== 'object') throw new Error('Choose a Google service account key.');
	const { type, project_id, client_email, private_key, token_uri } = value as Record<string, unknown>;
	if (type !== 'service_account' || typeof project_id !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project_id) ||
		typeof client_email !== 'string' || client_email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(client_email) ||
		typeof private_key !== 'string' || (token_uri !== undefined && token_uri !== VERTEX_TOKEN_URL)) {
		throw new Error('The file must be a Google service account key with a project ID, email and private key.');
	}
	try {
		const key = createPrivateKey(private_key);
		if (key.asymmetricKeyType !== 'rsa') throw new Error();
	} catch { throw new Error('The service account file contains an invalid RSA private key.'); }
	return { projectId: project_id, clientEmail: client_email, privateKey: private_key };
}

// Kept beside the database and outside its snapshots. A restored database on a new
// installation can keep the connection configuration and accept a fresh upload.
function encryptionKey(create: boolean): Buffer {
	const path = join(resolveDataDir(), 'vertex-credentials.key');
	if (create) {
		try { writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
	}
	const key = readFileSync(path);
	if (key.length !== 32) throw new Error('The server’s Vertex credential encryption key is invalid.');
	return key;
}

export function sealVertexServiceAccount(account: VertexServiceAccount): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', encryptionKey(true), iv);
	const data = Buffer.concat([cipher.update(JSON.stringify(account), 'utf8'), cipher.final()]);
	return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

export function openVertexServiceAccount(value: string): VertexServiceAccount {
	try {
		const [version, iv, tag, data] = value.split('.');
		if (version !== 'v1' || !iv || !tag || !data) throw new Error();
		const decipher = createDecipheriv('aes-256-gcm', encryptionKey(false), Buffer.from(iv, 'base64url'), { authTagLength: 16 });
		decipher.setAuthTag(Buffer.from(tag, 'base64url'));
		return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')) as VertexServiceAccount;
	} catch {
		throw new Error('The server could not read this Vertex credential. Upload the service account JSON again.');
	}
}
