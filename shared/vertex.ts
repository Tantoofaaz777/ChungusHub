export const VERTEX_LOCATIONS = [
	'global',
	'us-central1', 'us-east1', 'us-east4', 'us-west1', 'us-west4',
	'europe-west1', 'europe-west2', 'europe-west3', 'europe-west4',
	'asia-east1', 'asia-northeast1', 'asia-south1', 'asia-southeast1',
	'australia-southeast1', 'northamerica-northeast1', 'southamerica-east1'
] as const;

export type VertexLocation = typeof VERTEX_LOCATIONS[number];
export const DEFAULT_VERTEX_LOCATION: VertexLocation = 'global';
export type VertexServiceTier = 'standard' | 'flex';
export const MAX_VERTEX_CREDENTIAL_BYTES = 64 * 1024;

// Text models listed in Google Cloud's Flex PayGo documentation.
const VERTEX_FLEX_MODELS = new Set([
	'gemini-3.8-flash', 'gemini-3.8-flash-cyber', 'gemini-3.7-flash', 'gemini-3.6-flash',
	'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
	'gemini-3.1-pro-preview', 'gemini-3-flash-preview'
]);

export function supportsVertexFlexModel(model: string): boolean {
	return VERTEX_FLEX_MODELS.has(model.trim().replace(/^google\//, ''));
}

export function isVertexLocation(value: unknown): value is VertexLocation {
	return typeof value === 'string' && (VERTEX_LOCATIONS as readonly string[]).includes(value);
}

export interface VertexConnectionStatus {
	location: VertexLocation;
	serviceTier: VertexServiceTier;
	projectId: string | null;
	error?: string;
}
