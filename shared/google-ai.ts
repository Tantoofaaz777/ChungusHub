export function googleAiModelId(model: string): string {
	return model.trim().replace(/^models\//, '');
}
