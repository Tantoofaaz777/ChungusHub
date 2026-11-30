export const VERTEX_LOCATIONS = [
	'global',
	'us-central1', 'us-east1', 'us-east4', 'us-west1', 'us-west4',
	'europe-west1', 'europe-west2', 'europe-west3', 'europe-west4',
	'asia-east1', 'asia-northeast1', 'asia-south1', 'asia-southeast1',
	'australia-southeast1', 'northamerica-northeast1', 'southamerica-east1'
] as const;

export type VertexLocation = typeof VERTEX_LOCATIONS[number];
export const DEFAULT_VERTEX_LOCATION: VertexLocation = 'global';
export const MAX_VERTEX_CREDENTIAL_BYTES = 64 * 1024;

export function isVertexLocation(value: unknown): value is VertexLocation {
	return typeof value === 'string' && (VERTEX_LOCATIONS as readonly string[]).includes(value);
}

export interface VertexConnectionStatus {
	location: VertexLocation;
	projectId: string | null;
	error?: string;
}
