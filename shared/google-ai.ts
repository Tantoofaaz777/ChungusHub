// Google AI Studio's Flex and Priority inference docs list the same Gemini models.
const TIER_MODELS = new Set([
	'gemini-4-carbon', 'gemini-4-argon', 'gemini-4-neon', 'gemini-4-hydrogen',
	'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
	'gemini-3.1-pro-preview', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite'
]);

export function googleAiModelId(model: string): string {
	return model.trim().replace(/^models\//, '');
}

export function supportsGoogleAiServiceTiers(model: string): boolean {
	return TIER_MODELS.has(googleAiModelId(model));
}
