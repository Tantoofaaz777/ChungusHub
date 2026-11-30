import type { ProviderProfile } from './types';

export const vertexai: ProviderProfile = {
	name: 'vertexai',
	displayName: 'Google Vertex AI',
	defaultBaseUrl: 'https://aiplatform.googleapis.com',
	requiresApiKey: true,
	baseUrlEditable: false,
	paramPolicy: ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'seed'],
	media: { images: true }
};
